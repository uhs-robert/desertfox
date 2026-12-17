// A count on H and L (page.back, page.forward) makes one history jump that loads only the target page.
// The history is five pages of one tab. A recorder in the background keeps every navigation the tab starts (webNavigation.onBeforeNavigate, frame 0), so a page the count passes on the way shows up as a start, even when the next step cancels it before it commits.

export const areas = ["keys", "tabs", "bundles"];

import { evaluate_in_chrome } from "./rdp.mjs";
export async function run_cases({ rdp, events, wait_event, badge_is, run_case, open_page, press_keys, poll_until, settle_focus, in_background, in_active_tab, expect, url_of }) {
  const RECORDER = "desertfox_key_test_history_starts";
  const install_recorder = () =>
    in_background(`(() => {
      if (!globalThis.${RECORDER}) {
        globalThis.${RECORDER} = [];
        browser.webNavigation.onBeforeNavigate.addListener((details) => { if (details.frameId === 0) globalThis.${RECORDER}.push(details.url); });
      }
      return true;
    })()`);
  const take_starts = async () => (await in_background(`globalThis.${RECORDER}.splice(0)`)).map((url) => new URL(url).searchParams.get("id"));
  const active_id = async () => {
    const url = await in_background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab.url + "|" + tab.status)`);
    const [address, status] = url.split("|");
    return status === "complete" ? new URL(address).searchParams.get("id") : undefined;
  };
  const content_script_ready = () => in_active_tab(`document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`);
  // Waits for the tab to show `id`, loaded and with its content script running, then for the keys to reach it.
  const landed_on = async (id) => {
    await poll_until(`the tab to show ${id}`, async () => (await active_id()) === id && (await content_script_ready().catch(() => false)) === true, { timeout_ms: 8000 });
    await settle_focus();
  };

  // Pages 1 to 5, the newest last. The key test pages are served no-store, so every visit is a real load.
  const build_history = async (prefix) => {
    const ids = [1, 2, 3, 4, 5].map((n) => `${prefix}_${n}`);
    await open_page("page", ids[0], { new_tab: true });
    for (const id of ids.slice(1)) await open_page("page", id, {});
    await install_recorder();
    await take_starts();
    return ids;
  };
  const expect_only = async (ids, what) => {
    const starts = await take_starts();
    expect(JSON.stringify(starts) === JSON.stringify(ids), `${what}: the tab started ${JSON.stringify(starts)}, wanted ${JSON.stringify(ids)}`);
  };

  await run_case("3H lands three pages back and 3L three forward, and no page on the way starts to load", async () => {
    const [p1, p2, p3, p4, p5] = await build_history("ch_a");
    await press_keys("3H");
    await landed_on(p2);
    await expect_only([p2], "3H from the newest page");
    await press_keys("3L");
    await landed_on(p5);
    await expect_only([p5], "3L back to the newest page");
    await press_keys("4H");
    await landed_on(p1);
    await expect_only([p1], "4H");
    await press_keys("2L");
    await landed_on(p3);
    await expect_only([p3], "2L");
    void p4;
  });

  await run_case("9H from the newest of five pages lands on the oldest, and 9L from there on the newest", async () => {
    const [p1, , , , p5] = await build_history("ch_b");
    await press_keys("9H");
    await landed_on(p1);
    await expect_only([p1], "9H");
    await press_keys("9L");
    await landed_on(p5);
    await expect_only([p5], "9L");
  });

  await run_case("a page that replaces history.go and history.length does not change the jump", async () => {
    const [, p2] = await build_history("ch_c");
    await in_active_tab(`(() => {
      const script = document.createElement("script");
      script.textContent = "history.go = () => {}; History.prototype.go = () => {}; Object.defineProperty(history, 'length', { value: 1 });";
      document.documentElement.appendChild(script);
      return true;
    })()`);
    await press_keys("3H");
    await landed_on(p2);
    await expect_only([p2], "3H on a page with its own history.go");
  });

  await run_case("3H pressed in a child frame jumps the whole tab", async () => {
    const [, , p3] = await build_history("ch_d");
    await open_page("frames", "ch_d_frames", {});
    await take_starts();
    const badge = () => in_active_tab(`document.querySelector("[data-desertfox-mode]")?.getAttribute("data-desertfox-mode") ?? null`);
    await in_active_tab(`{ const inner = document.getElementById("same").contentDocument; inner.body.insertBefore(inner.createElement("input"), inner.body.firstChild).focus(); }`);
    await poll_until("the INSERT badge of the child frame", async () => (await badge()) === "INSERT", { timeout_ms: 8000 });
    await press_keys("-k", "Escape");
    await poll_until("the FRAME badge, the child frame in normal mode", async () => (await badge()) === "FRAME");
    await press_keys("3H");
    await landed_on(p3);
    await expect_only([p3], "3H from a child frame");
  });

  await run_case("dot repeat of 2H jumps two pages once", async () => {
    const [p1, , p3] = await build_history("ch_e");
    await press_keys("2H");
    await landed_on(p3);
    await expect_only([p3], "2H");
    await press_keys(".");
    await landed_on(p1);
    await expect_only([p1], "dot repeat of 2H");
  });

  await run_case("a macro that holds 2H jumps two pages once on replay", async () => {
    const [p1, , p3] = await build_history("ch_f");
    let mark = events.length;
    await press_keys("q", "a");
    await wait_event(mark, badge_is("ch_f_5", "NORMAL recording @a"), "the recording badge after qa");
    await press_keys("2H");
    await landed_on(p3);
    await expect_only([p3], "2H while recording");
    mark = events.length;
    await press_keys("q");
    await wait_event(mark, badge_is("ch_f_3", "NORMAL"), "the plain badge after q");
    await press_keys("@", "a");
    await landed_on(p1);
    await expect_only([p1], "replay of 2H");
  });

  // The prompt of a page that holds beforeunload is a dialog of the tab's own dialog box, in the browser window. The page counts its beforeunload events in sessionStorage, which the next page of the same site reads too.
  const PROMPT_DIALOG = `(() => { const window = Services.wm.getMostRecentWindow("navigator:browser"); const box = window.gBrowser.getTabDialogBox(window.gBrowser.selectedBrowser); return box._contentDialogManager._dialogs.map((dialog) => dialog._frame?.contentDocument?.querySelector("dialog")).filter((dialog) => dialog?.cancelDialog)`;
  const prompts_open = async () => Number(await evaluate_in_chrome(rdp, `${PROMPT_DIALOG}.length })()`));
  const answer_prompt = (button) => evaluate_in_chrome(rdp, `${PROMPT_DIALOG}[0].${button}(); return 1; })()`);
  const hold_page_with_beforeunload = () =>
    in_active_tab(`(() => {
      const script = document.createElement("script");
      script.textContent = "sessionStorage.block = '1'; addEventListener('beforeunload', (event) => { if (sessionStorage.block !== '1') return; sessionStorage.bu = String(Number(sessionStorage.bu || 0) + 1); event.preventDefault(); event.returnValue = ''; });";
      document.documentElement.appendChild(script);
      return true;
    })()`);
  const history_of_tab = async () => JSON.parse(await evaluate_in_chrome(rdp, `(() => { const history = Services.wm.getMostRecentWindow("navigator:browser").gBrowser.selectedBrowser.browsingContext.sessionHistory; return JSON.stringify({ index: history.index, count: history.count }); })()`));

  await run_case("3H over a page that asks before it unloads asks once, and staying leaves the history as it was", async () => {
    const [, p2, , , p5] = await build_history("ch_g");
    await hold_page_with_beforeunload();
    await press_keys("3H");
    await poll_until("the beforeunload prompt", async () => (await prompts_open()) >= 1, { timeout_ms: 8000 });
    expect((await prompts_open()) === 1, "a counted jump opened more than one prompt");
    await answer_prompt("cancelDialog");
    await poll_until("the prompt to close", async () => (await prompts_open()) === 0);
    expect((await in_active_tab(`sessionStorage.bu`)) === "1", "the page saw more than one beforeunload event");
    expect((await active_id()) === p5, "the tab left the page the user chose to stay on");
    await expect_only([], "staying on the page");
    expect(JSON.stringify(await history_of_tab()) === JSON.stringify({ index: 4, count: 5 }), `the history changed: ${JSON.stringify(await history_of_tab())}`);
    // The page lets go now, and the same count still lands where it should.
    await in_active_tab(`sessionStorage.block = "0"`);
    await press_keys("3H");
    await landed_on(p2);
    await expect_only([p2], "3H once the page lets go");
  });

  await run_case("leaving through the one prompt of 3H lands three pages back", async () => {
    const [, p2] = await build_history("ch_h");
    await hold_page_with_beforeunload();
    await press_keys("3H");
    await poll_until("the beforeunload prompt", async () => (await prompts_open()) >= 1, { timeout_ms: 8000 });
    await answer_prompt("acceptDialog");
    await landed_on(p2);
    await expect_only([p2], "3H through the prompt");
    expect((await in_active_tab(`sessionStorage.bu`)) === "1", "the page saw more than one beforeunload event");
    expect((await prompts_open()) === 0, "a second prompt is open");
  });
}
