// A count on H and L (page.back, page.forward) makes one history jump that loads only the target page.
// The history is five pages of one tab. A recorder in the background keeps every navigation the tab starts (webNavigation.onBeforeNavigate, frame 0), so a page the count passes on the way shows up as a start, even when the next step cancels it before it commits.

export const areas = ["keys", "tabs", "bundles", "module"];

import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { make_pdf, module_steps, read_state } from "./browser_module_steps.mjs";
import { evaluate_in_chrome } from "./rdp.mjs";
export async function run_cases(context) {
  const { rdp, events, wait_event, badge_is, run_case, setup, open_page, press_keys, poll_until, settle_focus, in_background, in_active_tab, expect, url_of } = context;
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
    const [p1, p2, p3, , p5] = await build_history("ch_a");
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
  // What the last call on the prompt's button answered. Chrome code that throws answers { error }, and nothing fails on it here.
  let prompt_answer;
  const answer_prompt = async (button) => (prompt_answer = await evaluate_in_chrome(rdp, `${PROMPT_DIALOG}[0].${button}(); return 1; })()`));
  // Adds to an error after a prompt was answered: what the answer gave and the prompts still open. Firefox builds a prompt's buttons late in its load, so a call before that does not close it.
  const rethrow_with_prompt_state = async (error) => {
    const prompts = await read_state(() => evaluate_in_chrome(rdp, `${PROMPT_DIALOG}.map((dialog) => ({ ready: dialog.ownerDocument.readyState, has_buttons: Boolean(dialog._buttons), cancel_disabled: dialog._buttons?.cancel?.disabled ?? null })) })()`));
    throw new Error(`${error.message} (the prompt's button call answered ${JSON.stringify(prompt_answer)}, prompts open now ${JSON.stringify(prompts)})`, { cause: error });
  };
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
    await poll_until("the prompt to close", async () => (await prompts_open()) === 0).catch(rethrow_with_prompt_state);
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
    await landed_on(p2).catch(rethrow_with_prompt_state);
    await expect_only([p2], "3H through the prompt");
    expect((await in_active_tab(`sessionStorage.bu`)) === "1", "the page saw more than one beforeunload event");
    expect((await prompts_open()) === 0, "a second prompt is open");
  });

  // The cases above run with the browser module idle, so the page code of the tab jumps. From here the module is on and answers `page_history.go`. Only the module goes past an end of the history: the page route does nothing there, so a count past an end that lands on the end shows the module ran.
  const steps = module_steps(context);
  const { chrome, turn_on_module, selected_spec, wait_loaded, focus_page, in_selected_page, open_tab } = steps;
  const { sleep } = context;
  const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-count-history-"));
  writeFileSync(join(files_dir, "long.pdf"), make_pdf(2), "latin1");
  const pdf_url = pathToFileURL(join(files_dir, "long.pdf")).href;

  await setup("turn the browser module on", () => turn_on_module());

  const load_in_tab = async (url) => {
    await chrome(`(async () => ${W}.gBrowser.selectedBrowser.fixupAndLoadURIString(${JSON.stringify(url)}, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }))()`);
    await wait_loaded((spec) => spec.startsWith(url.split("?")[0]));
    await poll_until(`${url} to draw its content`, () => in_selected_page(`(win) => win.document.readyState === "complete"`), { timeout_ms: 8000 });
    await focus_page();
  };
  const lands_on = (spec_start) =>
    poll_until(`the tab to show ${spec_start}`, async () => (await selected_spec()).startsWith(spec_start), { timeout_ms: 8000 }).catch(async (error) => {
      throw new Error(`${error.message}: it shows ${await selected_spec()}`, { cause: error });
    });

  await run_case("with the module on, a count past either end of an ordinary page's history lands on that end", async () => {
    const [p1, p2, , , p5] = await build_history("ch_m");
    await press_keys("3H");
    await landed_on(p2);
    await expect_only([p2], "3H with the module on");
    await press_keys("9L");
    await landed_on(p5);
    await expect_only([p5], "9L from the second page, past the newest");
    await press_keys("9H");
    await landed_on(p1);
    await expect_only([p1], "9H past the oldest");
  });

  await run_case("with the module on, a counted jump over a page that asks before it unloads asks once", async () => {
    const [, p2] = await build_history("ch_n");
    await hold_page_with_beforeunload();
    await press_keys("3H");
    await poll_until("the beforeunload prompt", async () => (await prompts_open()) >= 1, { timeout_ms: 8000 });
    await answer_prompt("acceptDialog");
    await landed_on(p2).catch(rethrow_with_prompt_state);
    expect((await in_active_tab(`sessionStorage.bu`)) === "1", "the page saw more than one beforeunload event");
    expect((await prompts_open()) === 0, "a second prompt is open");
  });

  // A page server that holds the response of chosen pages until released. A jump to a held page stays pending: `index` keeps the committed entry and `requestedIndex` names the target, which is the state a second count meets on a slow page.
  const held_ids = new Set();
  let waiting = [];
  const hold_server = createServer((request, response) => {
    const id = new URL(request.url, "http://127.0.0.1").pathname.split("/").pop();
    const answer = () => {
      if (!response.destroyed) response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><title>${id}</title><body>${id}</body>`);
    };
    if (held_ids.has(id)) waiting.push(answer);
    else answer();
  });
  await new Promise((resolve) => hold_server.listen(0, "127.0.0.1", resolve));
  context.on_teardown(() => new Promise((resolve) => hold_server.close(resolve)));
  const release_held = () => {
    held_ids.clear();
    for (const answer of waiting.splice(0)) answer();
  };
  const history_now = () => chrome(`(async () => { const h = ${W}.gBrowser.selectedBrowser.browsingContext.sessionHistory; return { index: h.index, requested: h.requestedIndex, count: h.count }; })()`);

  // Six pages of one tab, the newest (index 5) shown. Every page but the shown one is held, so a jump to it does not commit until `release_held`. `keys` are the counts pressed one right after the other. The tab must end on `wanted`.
  async function held_counts(name, keys, wanted) {
    await run_case(`with the module on and the first jump pending, ${name} ends on entry ${wanted}`, async () => {
      const ids = [0, 1, 2, 3, 4, 5].map((n) => `hc_${name.replace(/\W+/g, "_")}_${n}`);
      await open_tab(`http://127.0.0.1:${hold_server.address().port}/h/${ids[0]}`);
      for (const id of ids.slice(1)) await load_in_tab(`http://127.0.0.1:${hold_server.address().port}/h/${id}`);
      held_ids.clear();
      for (const id of ids.slice(0, 5)) held_ids.add(id);
      await focus_page();
      await press_keys(...keys[0]);
      await poll_until("the first jump to be pending", async () => (await history_now()).requested >= 0 && waiting.length >= 1, { timeout_ms: 8000 });
      const before = await history_now();
      await press_keys(...keys[1]);
      await sleep(800);
      const pending = await history_now();
      release_held();
      await sleep(1500);
      const after = await history_now();
      expect(after.index === wanted, `${name}: after the pending state ${JSON.stringify(before)} then ${JSON.stringify(pending)} the tab ended at ${JSON.stringify(after)}, wanted index ${wanted}`);
    });
  }
  await held_counts("2H 2H", [["2", "H"], ["2", "H"]], 1);
  await held_counts("3H 3H", [["3", "H"], ["3", "H"]], 0);
  await held_counts("9H 9H", [["9", "H"], ["9", "H"]], 0);
  await held_counts("9H 2L", [["9", "H"], ["2", "L"]], 2);
  await held_counts("2H 9L", [["2", "H"], ["9", "L"]], 5);

  // An about: page and the PDF viewer have no content script of DesertFox here, so the module's keys and the module's jump are the only route.
  await run_case("on about: pages and the PDF viewer, a count goes exactly that far and a count past the ends lands on them", async () => {
    const [first] = await build_history("ch_o");
    for (const url of ["about:robots", "about:about", pdf_url, "about:buildconfig"]) await load_in_tab(url);
    await press_keys("2H");
    await lands_on("about:about");
    await focus_page();
    await press_keys("1", "0", "L");
    await lands_on("about:buildconfig");
    await focus_page();
    await press_keys("3H");
    await lands_on("about:robots");
    await focus_page();
    await press_keys("9L");
    await lands_on("about:buildconfig");
    await focus_page();
    await press_keys("9H");
    await landed_on(first);
  });
}
