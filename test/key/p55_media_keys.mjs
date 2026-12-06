// The one-shot media keys on locked pages (browser_module/desertfox-media.js): on a restricted host (a test host that network.dns.localDomains points at this piece's server) ap plays a video with sound, which Firefox allows only from user input, and a>, aj, al, aP, aF, ]v, ;m and ;ym act on the page's media.
// Reader View runs DesertFox's page code, which cannot reach the video, so ap there goes through the module too.
// The media mode (aa, ;M) runs on the restricted host from the module's key claim: its keys act, a hint key from the mode keeps it, the normal keys outside its list reach the page, and Escape, a tab switch, a load and the last video leaving the page end it with nothing left claimed.
// A macro records the mode's keys there (`macro.mode_step`) and replays them in the mode (`macro.mode_replay_step`).
import { createServer } from "node:http";
import { module_steps, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["media", "hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const HOST = "media.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;
const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;

// `sound` is a video whose source has an audio track, so a play needs user input. `picture` has a video track only, for picture-in-picture and fullscreen.
const media_page = (sound, picture) => `<!doctype html><html><head><meta charset="utf-8"><title>media</title>
<style>body { margin: 0; } video { display: block; width: 320px; height: 180px; margin: 20px; background: #222; }</style></head><body>
<video id="sound" src="${sound}" loop></video><video id="picture" src="${picture}" loop style="width: 160px; height: 90px"></video></body></html>`;
// A player whose bar shows only after a pointer move over the player and hides 3 s later, as a site player's does. The link comes before the player, so reading order labels it first. The bar holds a fullscreen button, which makes the player the one `find_player` names.
const player_page = (picture, late = false) => `<!doctype html><html><head><meta charset="utf-8"><title>player</title>
<style>body { margin: 0; } a { display: block; margin: 20px; } #player { position: relative; width: 320px; height: 180px; margin: 20px; } #clip { display: block; width: 100%; height: 100%; background: #222; }
#bar { display: none; position: absolute; left: 0; right: 0; bottom: 0; gap: 12px; padding: 6px; background: #000a; } #bar button { width: 80px; height: 30px; }</style></head><body>
${late ? "" : `<a id="above" href="https://example.com/above">A link above the player</a>`}
<div id="player"><video id="clip" src="${picture}" loop></video><div id="bar"><button id="play">Play</button><button id="fs" aria-label="Fullscreen">Full</button></div></div>
<script>
const bar = document.getElementById("bar");
let hide;
document.getElementById("player").addEventListener("mousemove", () => {
  // The late player mounts its bar well after the move, so the first read finds nothing to label.
  clearTimeout(hide);
  ${late ? `setTimeout(() => (bar.style.display = "flex"), 120);` : `bar.style.display = "flex";`}
  hide = setTimeout(() => (bar.style.display = "none"), 3000);
});
</script></body></html>`;
// An article Reader View keeps, with the video inside it.
const article_page = (sound) => `<!doctype html><html><head><meta charset="utf-8"><title>An article with a video</title></head><body><article><h1>An article with a video</h1>
<ul>${Array.from({ length: 12 }, (_, index) => `Entry ${index + 1}`).map((word) => `<li><h3><a href="https://example.com/${word.replace(" ", "-")}">${word} is part of the long day of a desert fox</a></h3><p>A short note under the title of ${word}.</p></li>`).join("")}</ul>
${Array.from({ length: 12 }, (_, index) => `<p>Paragraph ${index + 1}. The desert fox walks at night across the dunes, and the sand keeps the heat of the day for a long time after the sun goes down.</p>`).join("\n")}

<figure><video id="sound" src="${sound}" controls loop width="320" height="180"></video></figure>
${Array.from({ length: 12 }, (_, index) => `<p>More text ${index + 1}. It hunts small animals and eats fruit when it finds some, and it rests in a burrow through the heat.</p>`).join("\n")}
</article></body></html>`;

// The module's which-key panel in the newest window, read through its closed shadow root, or null while none is up.
const PANEL_NOW = `(async () => {
  const host = [...Services.wm.getMostRecentWindow("navigator:browser").document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
  const root = host?.openOrClosedShadowRoot;
  if (!root) return null;
  return { rows: [...root.querySelectorAll(".row")].map((row) => row.textContent) };
})()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown, url_of, run_line, in_background } = context;
  const steps = module_steps(context);
  const panel = panel_steps(context, steps);
  const { chrome, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page, bar_message, wait_main_window_focus } = steps;
  // The harness server holds the media files. The page here loads them from it.
  const media_origin = new URL(url_of("page", "x")).origin;
  const sound = `${media_origin}/tone.wav`;
  const picture = `${media_origin}/clip.webm`;

  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    // A load that answers with no content leaves the page where it is.
    if (path === "/nocontent") return void response.writeHead(204).end();
    const body = path === "/media" ? media_page(sound, picture) : path === "/player" ? player_page(picture) : path === "/player_late" ? player_page(picture, true) : path === "/article" ? article_page(sound) : undefined;
    response.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://${HOST}:${server.address().port}`;

  // The module acts before the command's toast reaches the page, and the page's answer to the push takes one more round trip through the module. A tab closed before the answer turns the toast into a desktop notification, so a Reader View case waits for its last toast and then lets the answer land.
  const page_toast = () => in_selected_page(`(win) => [...win.document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
  const wait_page_toast = async (description, matches) => {
    await poll_until(description, async () => matches(await page_toast()), { timeout_ms: 5000 });
    await sleep(500);
  };

  const tab_case = (name, body) =>
    run_case(name, async () => {
      let case_error;
      try {
        await body();
      } catch (error) {
        case_error = error;
      }
      // A cleanup failure must not hide the case's own error, so it rides on it as the cause.
      try {
        await chrome(`(async () => { const doc = ${W}.document; if (doc.fullscreenElement) await doc.exitFullscreen(); })()`);
        await press_keys("-k", "Escape");
        await close_selected_tab();
        // The aP case's picture-in-picture window takes the focus, and the next piece types with none until the main window and its page have it back.
        await chrome(`(async () => { for (const w of Services.wm.getEnumerator(null)) if (w.document?.documentElement?.getAttribute("windowtype") === "Toolkit:PictureInPicture") w.close(); })()`);
        // A toast the page never answered falls back to a desktop notification window, which takes the focus. A push still in flight at the close answers within a round trip, so the check waits that long first. The windows close and the focus returns before the case fails, so one notification fails its own case and no later one.
        await sleep(500);
        const alerts = await chrome(`(async () => { const texts = []; for (const w of [...Services.wm.getEnumerator("alert:alert")]) { texts.push(w.document.documentElement.textContent.trim()); w.close(); } return texts; })()`);
        await wait_main_window_focus();
        if (alerts.length > 0) throw new Error(`a desktop notification opened: ${JSON.stringify(alerts)}`);
      } catch (cleanup_error) {
        if (case_error === undefined) throw cleanup_error;
        throw Object.assign(case_error, { message: `${case_error.message} (cleanup also failed: ${cleanup_error.message})`, cleanup_error });
      }
      if (case_error !== undefined) throw case_error;
    });
  const video = (id) => in_selected_page(`(win) => { const v = win.document.getElementById(${JSON.stringify(id)}) ?? win.document.querySelector(".moz-reader-content video"); return v && { paused: v.paused, muted: v.muted, rate: v.playbackRate, volume: v.volume, time: v.currentTime, ready: v.readyState, pip: win.document.pictureInPictureElement?.id ?? null, fullscreen: win.document.fullscreenElement?.id ?? null, src: v.currentSrc }; }`);
  // The mode the status bar shows, and whether the tab's <browser> still carries the media mode.
  const bar_mode = () => chrome(`(async () => ${W}.document.getElementById("desertfox-statusbar")?.querySelector(".dfx-mode")?.textContent ?? null)()`);
  const media_marked = () => chrome(`(async () => ${W}.gBrowser.selectedBrowser.hasAttribute("desertfox-module-media"))()`);
  const wait_mode = (text) => poll_until(`the bar to show ${text}`, async () => (await bar_mode()) === text, { timeout_ms: 5000 });
  async function enter_media() {
    await press_keys("a", "a");
    await wait_mode("MEDIA");
  }
  // Nothing of the mode is left: no badge, and `l` no longer seeks.
  async function mode_gone(what) {
    const why = () => chrome(`(async () => { const w = ${W}; const core = Services.desertfox_browser_module; return JSON.stringify({ owner: core.mode_owner?.(w), held: core.keys_held_by?.(w) ?? null, pending: core.module_pending?.(w) ?? null }); })()`);
    try {
      await poll_until(`${what}: the mode to end`, async () => !(await media_marked()) && (await bar_mode()) !== "MEDIA", { timeout_ms: 5000 });
    } catch (error) {
      throw new Error(`${error.message}, module ${await why()}, marked ${await media_marked()}, bar ${await bar_mode()}`);
    }
  }
  const wait_bar = (text) => poll_until(`the bar to say "${text}"`, async () => (await bar_message()) === text, { timeout_ms: 5000 });
  async function open_media() {
    await home("mk_media");
    await open_tab(`${origin}/media`);
    await poll_until("the media to load", async () => (await video("sound"))?.ready >= 3 && (await video("picture"))?.ready >= 3, { timeout_ms: 10000 });
    await focus_page();
  }
  async function start_hints(keys, what) {
    await press_keys(...keys);
    await poll_until(`${what}: the labels to show`, async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
  }
  // The label over the element of the page with this id, or null, as p55_frame_hints finds it.
  async function label_over(id) {
    const where = await in_selected_page(`(win) => { const rect = win.document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { left: rect.left, top: rect.top, dpr: win.devicePixelRatio }; }`);
    const label = await chrome(`(async () => {
      const w = ${W};
      const area = w.gBrowser.selectedBrowser.getBoundingClientRect();
      const scale = ${where.dpr} / w.devicePixelRatio;
      const x = Math.max(area.left, area.left + ${where.left} * scale), y = Math.max(area.top, area.top + ${where.top} * scale);
      let best = null, best_distance = Infinity;
      for (const host of w.document.querySelectorAll(".desertfox-page-hints")) for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
        const box = node.getBoundingClientRect();
        const distance = Math.abs(box.left - x) + Math.abs(box.top - y);
        if (distance < best_distance) [best, best_distance] = [node.textContent, distance];
      }
      return best_distance <= 3 ? best : null;
    })()`);
    return label;
  }
  async function pick_page_element(id) {
    const label = await label_over(id);
    expect(label !== null, `${id} got no label`);
    await press_keys(...label.split(""));
  }

  await setup("turn the module on, and point the test host at this piece's server as a restricted host", async () => {
    const read_pref = `(name) => !Services.prefs.prefHasUserValue(name) ? null : Services.prefs.getPrefType(name) === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : Services.prefs.getStringPref(name)`;
    const saved = await chrome(`(async () => Object.fromEntries(${JSON.stringify(TEST_PREFS)}.map((name) => [name, (${read_pref})(name)])))()`);
    on_teardown(() =>
      chrome(`(async () => {
        for (const [name, value] of Object.entries(${JSON.stringify(saved)})) {
          if (value === null) Services.prefs.clearUserPref(name);
          else if (typeof value === "boolean") Services.prefs.setBoolPref(name, value);
          else Services.prefs.setStringPref(name, value);
        }
      })()`),
    );
    await chrome(`(async () => {
      Services.prefs.setStringPref("network.dns.localDomains", "${HOST}");
      Services.prefs.setStringPref("${RESTRICTED_PREF}", Services.prefs.getStringPref("${RESTRICTED_PREF}", "") + ",${HOST}");
      Services.prefs.setBoolPref("dom.security.https_first", false);
    })()`);
    await steps.turn_on_module();
    await poll_until("the state to say the extension answers page hints", async () => (await session_value("desertfox_browser_module_state"))?.page_hints === true, { timeout_ms: 5000 });
  });

  await tab_case("ap on a restricted host plays a video with sound, which needs user input, and pauses it again", async () => {
    await open_media();
    await press_keys("a", "p");
    await poll_until("the video to play", async () => (await video("sound")).paused === false, { timeout_ms: 5000 });
    expect((await video("sound")).muted === false, "the video plays muted");
    await wait_bar("Playing");
    await sleep(300);
    await press_keys("a", "p");
    await poll_until("the video to pause", async () => (await video("sound")).paused === true, { timeout_ms: 5000 });
  });

  await tab_case("a>, aj and al step the speed, the volume and the position, and the bar says each", async () => {
    await open_media();
    await press_keys("a", ">");
    await poll_until("1.05x", async () => (await video("sound")).rate === 1.05, { timeout_ms: 5000 });
    await wait_bar("Speed 1.05x");
    await sleep(300);
    await press_keys("a", "j");
    await poll_until("95% volume", async () => (await video("sound")).volume === 0.95, { timeout_ms: 5000 });
    await wait_bar("Volume 95%");
    await sleep(300);
    await press_keys("a", "l");
    await poll_until("5 s in", async () => (await video("sound")).time >= 5, { timeout_ms: 5000 });
    await wait_bar("0:05");
  });

  await tab_case("aP opens picture-in-picture on the page's video, and the same command closes it", async () => {
    await open_media();
    // The sound video has no picture, so the picture video goes first.
    await in_selected_page(`(win) => { win.document.getElementById("sound").style.display = "none"; return true; }`);
    await press_keys("a", "P");
    await poll_until("picture-in-picture to open", async () => (await video("picture")).pip === "picture", { timeout_ms: 8000 });
    // The picture-in-picture window takes the focus, as it does for a user, and the nested session gives no window the focus back from a script. So the close runs the module's command for the tab directly, as the key would.
    await chrome(`(async () => { const w = ${W}; return Services.desertfox_browser_module.run_command("media.act", { action: "pip" }, { window: w, browser: w.gBrowser.selectedBrowser, tab: w.gBrowser.selectedTab }); })()`);
    await poll_until("picture-in-picture to close", async () => (await video("picture")).pip === null, { timeout_ms: 8000 });
  });

  await tab_case("aF puts the page's video fullscreen, and a second aF leaves", async () => {
    await open_media();
    await press_keys("a", "F");
    await poll_until("fullscreen", async () => (await video("sound")).fullscreen !== null, { timeout_ms: 8000 });
    await sleep(500);
    await press_keys("a", "F");
    await poll_until("fullscreen to end", async () => (await video("sound")).fullscreen === null, { timeout_ms: 8000 });
  });

  await tab_case("]v says the page has no next video", async () => {
    await open_media();
    await press_keys("]", "v");
    await wait_bar("No next video");
  });

  await tab_case(";m plays the picked video, and ;ym copies its web address", async () => {
    await open_media();
    await start_hints([";", "m"], ";m");
    await pick_page_element("sound");
    await poll_until("the picked video to play", async () => (await video("sound")).paused === false, { timeout_ms: 5000 });
    await chrome(`(async () => { Services.clipboard.emptyClipboard?.(Services.clipboard.kGlobalClipboard); })()`);
    await start_hints([";", "y", "m"], ";ym");
    await pick_page_element("picture");
    await poll_until("the copy", async () => (await chrome(clipboard_text)) === picture, { timeout_ms: 5000 });
  });

  await tab_case("aa starts the media mode: its keys seek, mute and play, the bar says MEDIA, and Escape ends it with nothing left claimed", async () => {
    await open_media();
    await enter_media();
    await press_keys("l");
    await poll_until("5 s in", async () => (await video("sound")).time >= 5, { timeout_ms: 5000 });
    await sleep(300);
    await press_keys("m");
    await poll_until("muted", async () => (await video("sound")).muted === true, { timeout_ms: 5000 });
    await sleep(300);
    await press_keys("m");
    await poll_until("unmuted", async () => (await video("sound")).muted === false, { timeout_ms: 5000 });
    await sleep(300);
    // Space plays with sound, which needs the mark of user input.
    await press_keys("-k", "space");
    await poll_until("the video to play", async () => (await video("sound")).paused === false, { timeout_ms: 5000 });
    await sleep(300);
    await press_keys("-k", "space");
    await poll_until("the video to pause", async () => (await video("sound")).paused === true, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await mode_gone("Escape");
    const before = (await video("sound")).time;
    await press_keys("l");
    await sleep(500);
    expect((await video("sound")).time === before, "l still seeks after the mode ended");
  });

  await tab_case("? in the media mode shows the mode's key list in the module's panel, and the next key closes it and still acts", async () => {
    await open_media();
    await enter_media();
    await press_keys("?");
    await poll_until("the media key list", async () => (await chrome(PANEL_NOW))?.rows.some((row) => row.includes("Seek forward")) === true, { timeout_ms: 5000 });
    expect(await media_marked(), "the list ended the mode");
    await press_keys("m");
    await poll_until("the list to close", async () => (await chrome(PANEL_NOW)) === null, { timeout_ms: 5000 });
    await poll_until("muted by the key that closed the list", async () => (await video("sound")).muted === true, { timeout_ms: 5000 });
    expect(await media_marked(), "the mode ended");
  });

  const wait_info = async (pattern) => {
    try {
      await poll_until(`the info line ${pattern}`, async () => pattern.test((await bar_message()) ?? ""), { timeout_ms: 5000 });
    } catch (error) {
      throw new Error(`${error.message}, the bar said ${JSON.stringify(await bar_message())}`);
    }
  };
  await tab_case("i in the media mode says the time, speed and volume of the video in the bar, and the count of players when two play", async () => {
    await open_media();
    await enter_media();
    await press_keys("l");
    await poll_until("5 s in", async () => (await video("sound")).time >= 5, { timeout_ms: 5000 });
    await sleep(300);
    await press_keys("i");
    await wait_info(/^0:0[5-9] of \d+:\d\d, 1x, volume 100%(, loop)?, paused$/);
    // Two playing videos: the line gets the count, and the numbers are the first one's.
    await in_selected_page(`(win) => { for (const id of ["sound", "picture"]) { const v = win.document.getElementById(id); v.muted = true; v.play(); } return true; }`);
    await poll_until("both videos to play", async () => (await video("sound")).paused === false && (await video("picture")).paused === false, { timeout_ms: 8000 });
    await sleep(300);
    await press_keys("i");
    await wait_info(/^\d+:\d\d of \d+:\d\d, 1x, volume 100%, muted(, loop)?, 2 players$/);
    expect(await media_marked(), "the mode went on");
  });

  // Each keydown the page sees, with its auto-repeats left out.
  const watch_page_keys = () => in_selected_page(`(win) => { const root = win.document.documentElement; root.dataset.seen = ""; win.addEventListener("keydown", (event) => { if (!event.repeat && event.key !== "Shift") root.dataset.seen += event.key; }); return true; }`);
  const page_keys = () => in_selected_page(`(win) => win.document.documentElement.dataset.seen`);

  await tab_case("in the media mode a, s, t, W and [ reach the page and run nothing, and : opens the line", async () => {
    await open_media();
    await enter_media();
    await watch_page_keys();
    await press_keys("t", "M", "s", "W", "a", "a", "[", "v");
    await poll_until("the page to get the keys", async () => (await page_keys()) === "tMsWaa[v", { timeout_ms: 5000 });
    expect(await media_marked(), "the mode ended");
    await press_keys(":");
    await panel.wait_open(": in the media mode");
  });

  await tab_case("a held ; and the keys of a path never reach the page, ;ym labels the media, and a key that breaks the path runs its own", async () => {
    await open_media();
    await enter_media();
    await watch_page_keys();
    await press_keys(";", "y", "d");
    await poll_until("d to reach the page", async () => (await page_keys()) === "d", { timeout_ms: 5000 });
    const seeks_to = async (what, time, ...keys) => {
      await in_selected_page(`(win) => { win.document.getElementById("sound").currentTime = 0; return true; }`);
      await poll_until("the start", async () => (await video("sound")).time === 0, { timeout_ms: 5000 });
      await press_keys(...keys);
      await poll_until(what, async () => (await video("sound")).time >= time, { timeout_ms: 5000 });
      await sleep(300);
      expect(Math.round((await video("sound")).time) === time, `${keys.join("")} went to ${(await video("sound")).time}`);
    };
    await seeks_to("5 s in, as the broken path drops the 3", 5, "3", ";", "y", "l");
    await seeks_to("10 s in, as the 2 counts anew", 10, "3", ";", "y", "2", "l");
    await seeks_to("15 s in, as the 3 counts anew", 15, "5", ";", "3", "l");
    await press_keys("3", ";", "0");
    await poll_until("the start again, as 0 is no digit of the dropped count", async () => (await video("sound")).time === 0, { timeout_ms: 5000 });
    await press_keys(";", "-k", "space");
    await sleep(500);
    expect((await video("sound")).paused === true, "Space after ; played the video");
    await start_hints([";", "y", "m"], ";ym from the mode");
    await press_keys("-k", "Escape");
    await poll_until("the labels to go", async () => (await chrome(label_count)) === 0, { timeout_ms: 5000 });
    expect(await media_marked(), "the mode ended");
    expect((await page_keys()) === "d", "the page saw a key of a path");
  });

  await tab_case("; in the media mode lists its three paths, Space holds them, a leaf that starts hints ends the hold, and a second Space ends it", async () => {
    await open_media();
    await enter_media();
    const rows_now = async () => (await chrome(PANEL_NOW))?.rows ?? null;
    const wait_rows = (what, count) => poll_until(what, async () => (await rows_now())?.length === count, { timeout_ms: 5000 });
    await press_keys(";");
    await wait_rows("the panel of ; with the paths M, m and y", 3);
    expect((await rows_now()).some((row) => row.includes("Start media mode at a video")), "the list names the path ;M");
    await press_keys("-k", "space");
    await sleep(500);
    expect((await video("sound")).paused === true, "the Space that opened the hold played the video");
    expect((await rows_now())?.length === 3, "the hold closed the panel");
    await press_keys("y");
    await wait_rows("the panel of ;y", 1);
    await press_keys("m");
    await poll_until("the labels of ;ym", async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    // The hint session holds the window's keys, so the hold is over: no keys of the mode stay reported and no panel is up.
    expect((await chrome(`(async () => JSON.stringify(Services.desertfox_browser_module.module_pending?.(${W}) ?? null))()`)) === "null", "the hold stayed after the hint start");
    expect((await rows_now()) === null, "a panel stayed over the labels");
    await press_keys("-k", "Escape");
    await poll_until("the labels to go", async () => (await chrome(label_count)) === 0, { timeout_ms: 5000 });
  });

  await tab_case("a second Space after ; and Space ends the hold and the panel, plays nothing and keeps the mode", async () => {
    await open_media();
    await enter_media();
    const rows_now = async () => (await chrome(PANEL_NOW))?.rows ?? null;
    await press_keys(";", "-k", "space");
    await poll_until("the held panel of ;", async () => (await rows_now())?.length === 3, { timeout_ms: 5000 });
    await press_keys("-k", "space");
    await poll_until("the second Space to close the panel", async () => (await rows_now()) === null, { timeout_ms: 5000 });
    expect((await video("sound")).paused === true, "the second Space played the video");
    expect(await media_marked(), "the second Space ended the mode");
    await press_keys("-k", "Escape");
    await poll_until("Escape to end the mode", async () => !(await media_marked()), { timeout_ms: 5000 });
  });

  await tab_case("a half-typed ; is gone once the focus went to the address bar and back, so m mutes", async () => {
    await open_media();
    await enter_media();
    await press_keys(";");
    await chrome(`(async () => { ${W}.gURLBar.focus(); })()`);
    await focus_page();
    await press_keys("m");
    await poll_until("muted", async () => (await video("sound")).muted === true, { timeout_ms: 5000 });
    expect((await chrome(label_count)) === 0, ";m ran");
  });

  await tab_case("aa on a page with no video says so and starts nothing", async () => {
    await open_media();
    await in_selected_page(`(win) => { for (const v of win.document.querySelectorAll("video")) v.remove(); return true; }`);
    await press_keys("a", "a");
    await wait_bar("No video on this page");
    expect(!(await media_marked()), "the mode started");
  });

  await tab_case("a tab switch, a load and the last video leaving the page each end the media mode", async () => {
    await open_media();
    await enter_media();
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`);
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[w.gBrowser.tabs.length - 1]; })()`);
    await mode_gone("a tab switch");
    await focus_page();
    await enter_media();
    await in_selected_page(`(win) => { win.location.reload(); return true; }`);
    await mode_gone("a load");
    await poll_until("the media to load again", async () => (await video("sound"))?.ready >= 3, { timeout_ms: 10000 });
    await focus_page();
    await enter_media();
    await in_selected_page(`(win) => { for (const v of win.document.querySelectorAll("video")) v.remove(); return true; }`);
    await mode_gone("the videos leaving the page");
  });

  await tab_case(";M starts the media mode on the picked video, whose keys then act on it alone, and a hint key from the mode keeps the mode", async () => {
    await open_media();
    await start_hints([";", "M"], ";M");
    await pick_page_element("picture");
    await wait_mode("MEDIA");
    await press_keys("m");
    await poll_until("the picked video to mute", async () => (await video("picture")).muted === true, { timeout_ms: 5000 });
    expect((await video("sound")).muted === false, "the larger video muted too");
    await sleep(300);
    // ;m from the mode plays the other video, and the mode holds after the hints end.
    await start_hints([";", "m"], ";m from the mode");
    await pick_page_element("sound");
    await poll_until("the sound video to play", async () => (await video("sound")).paused === false, { timeout_ms: 5000 });
    await wait_mode("MEDIA");
    await press_keys("-k", "Escape");
    await mode_gone("Escape after the hints");
  });

  await tab_case("f in the media mode wakes the player, so its hidden bar gets labels that come before the link above it, and the wake ends with the session", async () => {
    await home("mk_wake");
    await open_tab(`${origin}/player`);
    await poll_until("the video to load", async () => (await video("clip"))?.ready >= 1, { timeout_ms: 10000 });
    await focus_page();
    await enter_media();
    const bar_shown = () => in_selected_page(`(win) => win.document.getElementById("bar").style.display === "flex"`);
    expect(!(await bar_shown()), "the bar showed before any pointer move");
    await start_hints(["f"], "f in the media mode");
    expect(await bar_shown(), "the hint start did not wake the player");
    const [play, full, above] = [await label_over("play"), await label_over("fs"), await label_over("above")];
    expect(play !== null && full !== null && above !== null, `a label is missing: ${JSON.stringify({ play, full, above })}`);
    // The labels run a, s, d, ... in the order the extension ranks the targets, and reading order puts the link first.
    const letters = "asdfghjkl";
    expect(letters.indexOf(play) < letters.indexOf(above) && letters.indexOf(full) < letters.indexOf(above), `the link has a shorter label than the controls: ${JSON.stringify({ play, full, above })}`);
    // The wake holds the bar past its own 3 s, since it repeats while the labels show.
    await sleep(3600);
    expect(await bar_shown(), "the bar hid while the labels showed");
    await press_keys("-k", "Escape");
    await poll_until("the labels to go", async () => (await chrome(label_count)) === 0, { timeout_ms: 5000 });
    // With hint mode over the repeat is over, so the player hides its bar again. The mode stays.
    await poll_until("the bar to hide once the wake ended", async () => !(await bar_shown()), { timeout_ms: 6000 });
    expect((await bar_mode()) === "MEDIA", "the media mode ended with the hints");
  });

  await tab_case("f in the media mode on a player with no target before the wake still opens, and its late read labels the bar that mounts", async () => {
    await home("mk_wake_late");
    await open_tab(`${origin}/player_late`);
    await poll_until("the video to load", async () => (await video("clip"))?.ready >= 1, { timeout_ms: 10000 });
    await focus_page();
    await enter_media();
    await press_keys("f");
    await poll_until("the labels of the late bar", async () => (await chrome(label_count)) >= 2, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
    expect((await label_over("play")) !== null && (await label_over("fs")) !== null, "the late controls got no label");
    await press_keys("-k", "Escape");
    await poll_until("the labels to go", async () => (await chrome(label_count)) === 0, { timeout_ms: 5000 });
  });

  await tab_case("a macro of media mode keys on a restricted host records each key, and @a replays them there in the mode", async () => {
    const recording = () => in_background(`browser.storage.session.get("desertfox_macro_recording").then((items) => items.desertfox_macro_recording?.register ?? null)`);
    const macro_a = () => in_background(`browser.storage.local.get("desertfox_register_a").then((items) => items.desertfox_register_a ?? null)`);
    on_teardown(() => in_background(`browser.storage.session.remove("desertfox_macro_recording")`));
    await open_media();
    await in_background(`browser.storage.local.remove("desertfox_register_a")`);
    // q is the quality key in the media mode, so the recording starts and stops outside it.
    await press_keys("q", "a");
    await poll_until("the recording into a", async () => (await recording()) === "a");
    await poll_until("the tree to ask for the module's keys", async () => (await session_value("desertfox_browser_module_state"))?.tree?.records_keys === true);
    await enter_media();
    await press_keys("l");
    await poll_until("5 s in", async () => (await video("sound")).time >= 5, { timeout_ms: 5000 });
    await press_keys("m");
    await poll_until("muted", async () => (await video("sound")).muted === true, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await mode_gone("Escape");
    await press_keys("q");
    await poll_until("the macro in register a", async () => Array.isArray(await macro_a()), { timeout_ms: 5000 });
    const kept = (await macro_a()).map((step) => [step.id, step.args?.action ?? null, step.args?.value ?? null]);
    expect(JSON.stringify(kept) === JSON.stringify([["media.act", "enter", null], ["media.act", "seek", "up"], ["media.act", "mute", null], ["mode.escape", null, null]]), `the macro holds ${JSON.stringify(kept)}`);

    await in_selected_page(`(win) => { const v = win.document.getElementById("sound"); v.muted = false; v.currentTime = 0; return true; }`);
    await poll_until("the video back at the start", async () => (await video("sound")).time < 1 && (await video("sound")).muted === false, { timeout_ms: 5000 });
    await press_keys("@", "a");
    await poll_until("@a to mute the video in the mode", async () => (await video("sound")).muted === true, { timeout_ms: 5000 });
    expect((await video("sound")).time >= 5, "the replay did not seek");
    await mode_gone("the replayed Escape");
  });

  await tab_case("ap in Reader View plays the article's video through the module", async () => {
    // The harness's `:unset all` at the piece's end turns it off again.
    await home("mk_reader");
    await run_line(":set browser_module_pages true");
    await poll_until("the config snapshot with the setting on", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true, { timeout_ms: 5000 });
    await open_tab(`about:reader?url=${encodeURIComponent(`${origin}/article`)}`, { loaded: (spec) => spec.startsWith("about:reader") });
    await poll_until("the article's video to load", async () => (await video("sound"))?.ready >= 3, { timeout_ms: 10000 });
    await focus_page();
    await sleep(500);
    await press_keys("a", "p");
    await poll_until("the video to play", async () => (await video("sound")).paused === false, { timeout_ms: 5000 });
    expect((await video("sound")).muted === false, "the video plays muted");
    await wait_page_toast("the Playing toast in the page", (text) => text === "Playing");
  });

  await tab_case("aa in Reader View starts the page code's media mode, which plays and seeks through the module and ends on Escape", async () => {
    await home("mk_reader_mode");
    await run_line(":set browser_module_pages true");
    await poll_until("the config snapshot with the setting on", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true, { timeout_ms: 5000 });
    await open_tab(`about:reader?url=${encodeURIComponent(`${origin}/article`)}`, { loaded: (spec) => spec.startsWith("about:reader") });
    await poll_until("the article's video to load", async () => (await video("sound"))?.ready >= 3, { timeout_ms: 10000 });
    await focus_page();
    await sleep(500);
    await enter_media();
    expect(!(await media_marked()), "the module ran its own mode next to the page code's");
    // The seek runs while paused, so only the key can move the position.
    await press_keys("l");
    await poll_until("5 s in", async () => (await video("sound")).time >= 5, { timeout_ms: 5000 });
    await wait_page_toast("the seek toast in the page", (text) => /^0:0[5-9]/.test(text));
    await press_keys("-k", "space");
    await poll_until("the video to play", async () => (await video("sound")).paused === false, { timeout_ms: 5000 });
    await wait_page_toast("the Playing toast in the page", (text) => text === "Playing");
    await press_keys("?");
    await poll_until("the page's key list", async () => (await in_selected_page(`(win) => [...win.document.documentElement.children].some((child) => child.hasAttribute("data-desertfox-whichkey") && child.isConnected)`)) === true, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await press_keys("-k", "Escape");
    await mode_gone("Escape in Reader View");
  });

  await tab_case("a load the background starts ends item mode in Reader View, where only the module reaches the page", async () => {
    await home("mk_reader_item");
    await run_line(":set browser_module_pages true");
    await poll_until("the config snapshot with the setting on", async () => (await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true, { timeout_ms: 5000 });
    const reader_url = `about:reader?url=${encodeURIComponent(`${origin}/article`)}`;
    await open_tab(reader_url, { loaded: (spec) => spec.startsWith("about:reader") });
    await poll_until("the article's video to load", async () => (await video("sound"))?.ready >= 3, { timeout_ms: 10000 });
    await focus_page();
    await sleep(500);
    await press_keys("I");
    await wait_mode("ITEM");
    // A load that answers 204 leaves the page in place, so no unload ends the mode and the step off from the background is the only thing that does.
    await run_line(`:open ${origin}/nocontent`);
    await sleep(1500);
    // The bar follows the background, so the page's own mode shows in what j does: a scroll in normal mode, a move to the next item in item mode.
    await press_keys("j");
    await poll_until("j to scroll the page, which item mode would not", async () => (await in_selected_page(`(win) => win.scrollY`)) > 0, { timeout_ms: 5000 });
    expect((await in_selected_page(`(win) => win.document.activeElement?.localName`)) !== "a", "j moved to an item after the background ended item mode");
  });
}
