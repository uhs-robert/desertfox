// Hints over the address bar's results (browser_module/desertfox-chrome-hints.js, started by desertfox-popup-walk.js): once Tab moved into the results, ;c labels them inside Firefox's own view and a label opens its row, with no letter typed into the field.
// Also a g with no B after it goes back into the field, f labels the same rows, Escape ends the labels and leaves the view, and a quick action that restarts Firefox only waits for Enter.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "toolbar", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
// Three bookmarks give the results rows, with no network. Each opens a page of the test server.
const RESULT_WORD = "abhintrow";

// Chrome code: every label in the view's layer, with the view element its top left corner sits on.
const LABELS = `(async () => {
  const view = ${W}.gURLBar.view.panel;
  const candidates = [...view.querySelectorAll(".urlbarView-row-inner, [role=button], button.searchbar-engine-one-off-item")].filter((el) => el.checkVisibility());
  const describe = (el) => el.getAttribute("data-action") ? "action:" + el.getAttribute("data-action") : el.closest(".urlbarView-row")?.result?.payload?.url ?? el.className;
  const out = [];
  for (const host of view.querySelectorAll(".desertfox-chrome-hints")) {
    for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
      const box = node.getBoundingClientRect();
      let best, best_distance = Infinity;
      for (const el of candidates) {
        const r = el.getBoundingClientRect();
        const distance = Math.abs(r.left - box.left) + Math.abs(r.top - box.top);
        if (distance < best_distance) [best, best_distance] = [el, distance];
      }
      out.push({ text: node.textContent, target: best ? describe(best) : "", off: best_distance });
    }
  }
  return out;
})()`;
const MARKS = `(async () => [...${W}.gURLBar.view.panel.querySelectorAll(".desertfox-chrome-hints")].filter((host) => host.openOrClosedShadowRoot.querySelector(".desertfox-confirm")).length)()`;
const LAYERS = `(async () => ${W}.document.querySelectorAll(".desertfox-chrome-hints").length + ${W}.gURLBar.view.panel.querySelectorAll(".desertfox-chrome-hints").length)()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, url_of, take_shot, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, home } = steps;
  const results = () => chrome(`(async () => { const w = ${W}; const bar = w.gURLBar; return { open: bar.view.isOpen, row: bar.view.selectedRowIndex, rows: bar.view.visibleRowCount, value: bar.value, caret: bar.inputField.selectionStart, behavior: bar.controller.userSelectionBehavior, focused: w.document.commandDispatcher.focusedElement === bar.inputField, url: w.gBrowser.selectedBrowser.currentURI.spec }; })()`);
  const labels_now = () => chrome(LABELS);
  const address_of = (n) => url_of("page", `ab_row_${n}`);

  // `move` is the key that moves into the results: Tab, or Down where Tab leaves the bar (a row of quick actions alone takes no Tab).
  async function into_results(word = RESULT_WORD, rows = 4, move = "Tab") {
    await chrome(`(async () => { const w = ${W}; w.gURLBar.focus(); w.gURLBar.value = ""; })()`);
    await sleep(300);
    await press_keys(word);
    await poll_until("the results to show", async () => {
      const now = await results();
      return now.open && now.rows >= rows && now.value === word;
    }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await results())}`);
    });
    await press_keys("-k", move);
    await poll_until(`${move} to move into the results`, async () => ["tab", "arrow"].includes((await results()).behavior)).catch(async (error) => {
      const view = await chrome(`(async () => [...${W}.gURLBar.view.panel.querySelectorAll(".urlbarView-row")].map((row) => [row.getAttribute("type"), row.result?.providerName, [...row.querySelectorAll("[data-action]")].map((b) => b.getAttribute("data-action")).join("/"), row.checkVisibility()]))()`);
      throw new Error(`${error.message}: ${JSON.stringify(await results())} ROWS ${JSON.stringify(view)}`);
    });
    return results();
  }
  // A case that fails with labels or a mark up would leave the window's keys held. Each case leaves the bar as it found it.
  const results_case = (page_id, name, body) =>
    run_case(name, async () => {
      await home(page_id);
      try {
        await body();
      } finally {
        if ((await chrome(LAYERS)) > 0) await press_keys("-k", "Escape");
        await chrome(`(async () => { const w = ${W}; w.gURLBar.value = ""; w.gURLBar.handleRevert?.(); w.gURLBar.view.close(); w.gBrowser.selectedBrowser.focus(); })()`);
      }
    });
  async function start(keys, what) {
    const before = await results();
    await press_keys(...keys);
    await poll_until(`${what}: the labels to show`, async () => (await labels_now()).length > 0, { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await results())}`);
    });
    // A label counts a typed key only once it has shown a while.
    await sleep(450);
    const now = await results();
    expect(now.value === before.value && now.caret === before.caret && now.open && now.focused, `${what} changed the field or the view: ${JSON.stringify(before)} then ${JSON.stringify(now)}`);
    return labels_now();
  }

  await setup("turn the module on and add the bookmarks", async () => {
    await steps.turn_on_module();
    const urls = [1, 2, 3].map(address_of);
    on_teardown(() => chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); for (const url of ${JSON.stringify(urls)}) { const mark = await PlacesUtils.bookmarks.fetch({ url }); if (mark) await PlacesUtils.bookmarks.remove(mark); } })()`));
    await chrome(`(async () => { const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); for (const [index, url] of ${JSON.stringify(urls)}.entries()) await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url, title: "${RESULT_WORD} " + index }); })()`);
  });

  await results_case("ab_pick", "after Tab ;c labels each row inside the view with the field untouched, and a row's label opens its page", async () => {
    await into_results();
    const labels = await start([";", "c"], ";c");
    const targets = labels.map((label) => label.target);
    for (const n of [1, 2, 3]) expect(targets.includes(address_of(n)), `no label on the bookmark ${n}: ${targets.join(", ")}`);
    expect(labels.every((label) => label.off <= 2), `a label sits away from its row: ${JSON.stringify(labels)}`);
    await take_shot("/tmp/desertfox-address-bar-hints.png");
    const label = labels.find((each) => each.target === address_of(2)).text;
    await press_keys(...label.split(""));
    await poll_until("the label to open the bookmark's page in the tab", async () => (await results()).url === address_of(2), { timeout_ms: 5000 });
    await poll_until("the labels to go", async () => (await chrome(LAYERS)) === 0, { timeout_ms: 3000 });
  });

  await results_case("ab_reload", "r labels the results again, and a row's label then opens its page", async () => {
    await into_results();
    await start([";", "c"], ";c");
    await press_keys("r");
    await poll_until("r to read the results again", async () => (await steps.session_value("desertfox_chrome_hints"))?.read === 1, { timeout_ms: 3000 });
    await sleep(450);
    const label = (await labels_now()).find((each) => each.target === address_of(2)).text;
    await press_keys(...label.split(""));
    await poll_until("the label to open the bookmark's page in the tab", async () => (await results()).url === address_of(2), { timeout_ms: 5000 });
  });

  // The module reads each row's result in its own realm. The pick above already needs that: a result the module cannot read never matches. These read it more directly.
  await results_case("ab_realm", "the module reads a row's web address, refuses a row whose result was replaced, and makes a javascript: row wait", async () => {
    const opened = () => chrome(`(async () => [...${W}.gBrowser.tabs].map((tab) => tab.linkedBrowser.currentURI.spec))()`);
    await into_results();
    let labels = await start(["F"], "F");
    expect(labels.length === 3 && [1, 2, 3].every((n) => labels.some((label) => label.target === address_of(n))), `F did not label exactly the three bookmarks: ${JSON.stringify(labels)}`);
    await press_keys(...labels.find((label) => label.target === address_of(1)).text.split(""));
    await poll_until("F to open the bookmark's address in a new tab", async () => (await opened()).includes(address_of(1)), { timeout_ms: 5000 });
    // F opens in the background, so the stages below still read this case's tab.
    expect((await results()).url === url_of("page", "ab_realm"), `F left another tab in front: ${(await results()).url}`);

    await chrome(`(async () => { const w = ${W}; w.gURLBar.value = ""; w.gURLBar.view.close(); })()`);
    await into_results();
    labels = await start([";", "c"], ";c before the result is replaced");
    await chrome(`(async () => { const row = [...${W}.gURLBar.view.panel.querySelectorAll(".urlbarView-row")].find((each) => each.result?.payload?.url === ${JSON.stringify(address_of(2))}); row.result = { ...row.result, payload: { ...row.result.payload } }; })()`);
    await press_keys(...labels.find((label) => label.target === address_of(2)).text.split(""));
    await poll_until("the labels to go", async () => (await chrome(LAYERS)) === 0, { timeout_ms: 3000 });
    await sleep(500);
    expect((await results()).url === url_of("page", "ab_realm"), `a row whose result was replaced opened: ${(await results()).url}`);

    const script = "javascript:document.title='abhintrow ran'";
    await chrome(`(async () => { Services.prefs.setBoolPref("browser.urlbar.filter.javascript", false); const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); await PlacesUtils.bookmarks.insert({ parentGuid: PlacesUtils.bookmarks.unfiledGuid, url: ${JSON.stringify(script)}, title: "${RESULT_WORD} script" }); const w = ${W}; w.gURLBar.value = ""; w.gURLBar.view.close(); })()`);
    try {
      await into_results(RESULT_WORD, 5);
      labels = await start([";", "c"], ";c with a javascript: row");
      const label = labels.find((each) => each.target === script);
      expect(label !== undefined, `the javascript: row got no label: ${JSON.stringify(labels)}`);
      await press_keys(...label.text.split(""));
      await poll_until("the javascript: pick to mark the row", async () => (await chrome(MARKS)) === 1, { timeout_ms: 3000 });
      await press_keys("-k", "Escape");
      await poll_until("Escape to drop the mark", async () => (await chrome(LAYERS)) === 0, { timeout_ms: 3000 });
      expect((await chrome(`(async () => ${W}.gBrowser.selectedBrowser.contentTitle)()`)) !== "abhintrow ran", "the javascript: row ran without Enter");
    } finally {
      await chrome(`(async () => { Services.prefs.clearUserPref("browser.urlbar.filter.javascript"); const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs"); const mark = await PlacesUtils.bookmarks.fetch({ url: ${JSON.stringify(script)} }); if (mark) await PlacesUtils.bookmarks.remove(mark); })()`);
    }
  });

  await results_case("ab_give_back", "a ; with no c after it goes back into the field at the caret, ahead of the next key", async () => {
    const before = await into_results();
    await press_keys(";");
    await sleep(200);
    expect((await results()).value === before.value, "the held ; showed in the field before the next key");
    await press_keys("x");
    await poll_until("the ; to come back ahead of x", async () => (await results()).value === `${before.value};x`, { timeout_ms: 3000 }).catch(async (error) => {
      throw new Error(`${error.message}: ${JSON.stringify(await results())}`);
    });
    expect((await results()).caret === before.caret + 2, "the caret is not after ;x");
  });

  await results_case("ab_follow", "after Tab f labels the rows, Escape ends the labels and leaves the view open, and the next Escape is Firefox's", async () => {
    await into_results();
    const labels = await start(["f"], "f");
    expect(labels.some((label) => label.target === address_of(1)), `f labelled no bookmark: ${JSON.stringify(labels)}`);
    await press_keys("-k", "Escape");
    await poll_until("Escape to end the labels", async () => (await chrome(LAYERS)) === 0, { timeout_ms: 3000 });
    expect((await results()).open, "the labels' Escape closed the view");
    await press_keys("-k", "Escape");
    await poll_until("the next Escape to close the view", async () => !(await results()).open, { timeout_ms: 3000 });
  });

  await results_case("ab_restart", "the restart quick action only waits for Enter, and Escape drops the mark with Firefox still running", async () => {
    await into_results("restart", 2, "Down");
    const labels = await start([";", "c"], ";c on the quick actions");
    const restart = labels.find((label) => label.target === "action:restart");
    expect(restart !== undefined, `the restart action got no label: ${JSON.stringify(labels)}`);
    await press_keys(...restart.text.split(""));
    await poll_until("the restart pick to mark the action", async () => (await chrome(MARKS)) === 1, { timeout_ms: 3000 });
    await press_keys("-k", "Escape");
    await poll_until("Escape to drop the mark", async () => (await chrome(LAYERS)) === 0, { timeout_ms: 3000 });
    expect((await chrome(`(async () => Services.startup.shuttingDown)()`)) === false, "Firefox began to shut down");
  });
}
