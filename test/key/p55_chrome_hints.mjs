// Hints over Firefox's own UI (browser_module/desertfox-chrome-hints.js, src/background/chrome_hints.ts): the cost of the layer.
// Labels sit on their targets at twice the pixel density, and one typed key goes from the keydown in chrome to the narrowed labels in time.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "toolbar", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";

// Chrome code: every label of every layer in the window, with how far its top left corner is from the nearest target.
const LABELS = `(async () => {
  const w = ${W};
  const doc = w.document;
  const candidates = [...doc.querySelectorAll("toolbarbutton, tab.tabbrowser-tab, menubar > menu, richlistitem, button, moz-button")];
  for (const host of doc.querySelectorAll("sidebar-main")) if (host.shadowRoot) candidates.push(...host.shadowRoot.querySelectorAll("moz-button, button"));
  const out = [];
  for (const host of doc.querySelectorAll(".desertfox-chrome-hints")) {
    const root = host.openOrClosedShadowRoot;
    for (const node of root.querySelectorAll(".desertfox-hint")) {
      const box = node.getBoundingClientRect();
      let best_distance = Infinity;
      for (const el of candidates) {
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        const distance = Math.abs(r.left - box.left) + Math.abs(r.top - box.top);
        if (distance < best_distance) best_distance = distance;
      }
      out.push({ text: node.textContent, off: best_distance });
    }
  }
  return out;
})()`;
const LAYER_COUNT = `(async () => ${W}.document.querySelectorAll(".desertfox-chrome-hints").length)()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, focus_page, home } = steps;
  const labels_now = () => chrome(LABELS);
  const layers = () => chrome(LAYER_COUNT);
  // A grant surface counts a typed key only once its labels have shown a while, as a user's first key comes after reading them.
  const labels_seen = () => sleep(450);

  async function start_hints(what) {
    // A case that fails with labels up would leave the keys with the session.
    on_teardown(async () => {
      if ((await layers()) > 0) await press_keys("-k", "Escape");
    });
    // A loading page shows the stop button in place of reload.
    await steps.wait_loaded();
    await focus_page();
    await press_keys(";", "c");
    await poll_until(`${what}: the labels to show`, async () => (await labels_now()).length > 0, { timeout_ms: 4000 });
    await labels_seen();
    return labels_now();
  }
  async function expect_no_layer(what) {
    await poll_until(`${what}: the layer to go`, async () => (await layers()) === 0, { timeout_ms: 3000 });
    await poll_until(`${what}: the extension to drop its session`, async () => (await session_value(SESSION_KEY)) === null, { timeout_ms: 3000 });
  }

  await setup("turn the module on", async () => {
    await steps.turn_on_module();
  });

  await run_case("labels sit on their targets at twice the pixel density", async () => {
    await home("ch_hidpi");
    on_teardown(() => chrome(`(async () => Services.prefs.clearUserPref("layout.css.devPixelsPerPx"))()`));
    await chrome(`(async () => Services.prefs.setCharPref("layout.css.devPixelsPerPx", "2"))()`);
    await sleep(800);
    const labels = await start_hints("HiDPI");
    expect(labels.length > 3 && labels.every((label) => label.off <= 2), `a label sits away from its target at 2x: ${JSON.stringify(labels.filter((label) => label.off > 2).slice(0, 3))}`);
    await press_keys("-k", "Escape");
    await expect_no_layer("Escape at 2x");
  });

  await run_case("the round trip of one typed key, from the keydown in chrome to the narrowed labels", async () => {
    await home("ch_latency");
    // More targets than letters, so labels of two letters exist and one letter narrows.
    await chrome(`(async () => { const w = ${W}; for (let i = 0; i < 10; i++) w.gBrowser.addTrustedTab("about:blank", { inBackground: true }); })()`);
    on_teardown(() => chrome(`(async () => { const w = ${W}; for (const tab of [...w.gBrowser.tabs]) if (tab.linkedBrowser.currentURI.spec === "about:blank" && !tab.selected) w.gBrowser.removeTab(tab); })()`));
    // The module stamps each key push with the time it took the keydown. Each change of the labels marks a draw.
    await chrome(`(async () => { Services.desertfox_key_test_marks = { draws: [] }; })()`);
    on_teardown(() => chrome(`(async () => { Services.desertfox_key_test_unmark?.(); delete Services.desertfox_key_test_unmark; delete Services.desertfox_key_test_marks; })()`));
    const labels = await start_hints("latency");
    const long_label = labels.find((label) => label.text.length >= 2);
    expect(long_label !== undefined, "no label of two letters to narrow");
    await chrome(`(async () => {
      const w = ${W};
      const host = w.document.querySelector(".desertfox-chrome-hints");
      const box = host.openOrClosedShadowRoot.querySelector(".desertfox-hints");
      const observer = new w.MutationObserver(() => Services.desertfox_key_test_marks.draws.push(Date.now()));
      observer.observe(box, { childList: true });
      Services.desertfox_key_test_unmark = () => observer.disconnect();
    })()`);
    const first = long_label.text[0];
    for (let round = 0; round < 10; round++) {
      const draws = (await chrome(`(async () => Services.desertfox_key_test_marks.draws.length)()`)) + 1;
      await press_keys(...(round % 2 === 0 ? [first] : ["-k", "BackSpace"]));
      await poll_until(`draw ${draws}`, async () => (await chrome(`(async () => Services.desertfox_key_test_marks.draws.length)()`)) >= draws, { timeout_ms: 3000 });
      await sleep(150);
    }
    const draws = (await chrome(`(async () => Services.desertfox_key_test_marks)()`)).draws;
    const session = (await session_value(SESSION_KEY)).session;
    const keys = ((await session_value("desertfox_browser_module_from_module")) ?? []).filter((message) => message.kind === "chrome_hints.key" && message.args.session === session).map((message) => message.sent_at);
    const trips = keys.slice(-10).map((at, index) => draws.slice(-keys.slice(-10).length)[index] - at);
    const sorted = [...trips].sort((a, b) => a - b);
    console.log(`chrome hints key round trip ms: ${trips.join(", ")} (median ${sorted[5]}, max ${sorted.at(-1)})`);
    expect(sorted[5] < 200, `the median round trip is ${sorted[5]} ms`);
    await press_keys("-k", "Escape");
    await expect_no_layer("Escape after the timing");
  });
}
