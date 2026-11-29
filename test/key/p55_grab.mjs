// `;gg` and `;Gg` on locked pages (browser_module/desertfox-grab.js, with the hint passes of desertfox-chrome-hints.js and desertfox-content-hints.js): the source pass, the target pass or the grab mode, and the drop on the user's Enter.
// On about:preferences it reorders the search engines, on about:addons it refuses with a notice, and on a restricted host (a test host that network.dns.localDomains points at this piece's server) it reorders a page's own sortable list through the frame script.
import { createServer } from "node:http";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const HOST = "grab.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 400;
// The delay before the Enter of a grant's mark counts, with a margin.
const MARK_MS = 700;
const label_count = `(async () => [...${W}.document.querySelectorAll(".desertfox-page-hints")].reduce((sum, host) => sum + host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint").length, 0))()`;

// A sortable list of the kind a web page builds with html5 drag: each item says its id in dragstart, and a drop puts the dragged item before the one it lands on.
const SORTABLE = `<!doctype html><html><head><meta charset="utf-8"><title>sortable</title>
<style>body { margin: 0; font: 16px sans-serif; } li { width: 200px; height: 36px; margin: 6px; background: #ddd; list-style: none; }</style></head><body>
<ul id="list"><li id="i1" draggable="true">One</li><li id="i2" draggable="true">Two</li><li id="i3" draggable="true">Three</li></ul>
<script>
const list = document.getElementById("list");
list.addEventListener("dragstart", (event) => event.dataTransfer.setData("text/plain", event.target.id));
list.addEventListener("dragover", (event) => event.preventDefault());
list.addEventListener("drop", (event) => {
  event.preventDefault();
  const dragged = document.getElementById(event.dataTransfer.getData("text/plain"));
  const onto = event.target.closest("li");
  if (dragged && onto && dragged !== onto) list.insertBefore(dragged, onto.nextSibling);
});
</script></body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, close_selected_tab, home, in_selected_page, bar_message } = steps;

  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    response.writeHead(path === "/sortable" ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(path === "/sortable" ? SORTABLE : "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://${HOST}:${server.address().port}`;

  const tab_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await press_keys("-k", "Escape");
        await close_selected_tab();
      }
    });
  async function start_hints(keys, what) {
    await press_keys(...keys);
    await poll_until(`${what}: the labels to show`, async () => (await chrome(label_count)) > 0, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
  }
  // The label over the element `find` returns in the page, `(win) => element`. Firefox's own numbers on both sides, as p55_state_hints finds a label.
  async function label_on(find) {
    const where = await in_selected_page(`(win) => { const rect = (${find})(win)?.getBoundingClientRect(); return rect ? { left: rect.left, top: rect.top, dpr: win.devicePixelRatio } : null; }`);
    if (!where) return null;
    return chrome(`(async () => {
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
  }
  async function pick(find, what) {
    const label = await label_on(find);
    expect(label !== null, `${what} got no label`);
    await press_keys(...label.split(""));
  }
  // The target pass's labels replace the source pass's, and its session is the one that holds no `grab_source`. Waiting for the source's session to be gone alone would pass in the gap between the two, before the target pass draws.
  async function wait_target_pass(what) {
    await poll_until(`${what}: the target pass to start`, async () => {
      const stored = await session_value("desertfox_chrome_hints");
      return !!stored && stored.grab_source === undefined && (stored.labels?.length ?? 0) > 0 && (await chrome(label_count)) > 0;
    }, { timeout_ms: 5000 });
    await sleep(LABELS_SEEN_MS);
  }

  // The mode the module's status bar shows, and the grab mode's owner of the window.
  const bar_mode = () => chrome(`(async () => { const bar = ${W}.document.getElementById("desertfox-statusbar"); return bar?.hasAttribute("data-on") ? (bar.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null) : null; })()`);
  const mode_owner = () => chrome(`(async () => Services.desertfox_browser_module.mode_owner(${W}) ?? null)()`);
  async function wait_grab_mode(what) {
    await poll_until(`${what}: the grab mode`, async () => (await mode_owner()) === "grab" && (await bar_mode()) === "GRAB", { timeout_ms: 5000 });
  }
  async function wait_no_grab_mode(what) {
    await poll_until(`${what}: the grab mode to end`, async () => (await mode_owner()) === null && (await bar_mode()) !== "GRAB", { timeout_ms: 5000 });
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
    await poll_until("the state to say the extension answers page hints", async () => (await session_value(STATE_KEY))?.page_hints === true, { timeout_ms: 5000 });
  });

  // Firefox 161 has no `Services.search`: the search service is a module of its own, as about:preferences imports it.
  const SEARCH = `ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs").SearchService`;
  const engine_names = () => chrome(`(async () => (await ${SEARCH}.getVisibleEngines()).map((engine) => engine.name))()`);
  // The engine list's items in the page and the handle of each, through their shadow roots.
  const ENGINE_ITEMS = `(win) => [...win.document.querySelector("#engineList").querySelectorAll("moz-box-item:not([static])")]`;
  const engine_item = (index) => `(win) => (${ENGINE_ITEMS})(win).at(${index})`;
  const engine_handle = (index) => `(win) => { const item = (${ENGINE_ITEMS})(win).at(${index}); return item.querySelector(".handle") ?? item.openOrClosedShadowRoot?.querySelector(".handle"); }`;

  await tab_case(";gg on about:preferences drags a search engine's handle onto the last engine, and only the user's Enter drops it there", async () => {
    await home("gr_prefs");
    await open_tab("about:preferences#search");
    await poll_until("the engine list", () => in_selected_page(`(win) => (${ENGINE_ITEMS})(win).length >= 3 && !!(${engine_handle(0)})(win)`), { timeout_ms: 10000 });
    const before = await engine_names();
    expect(before.length >= 3, `the test profile has too few engines: ${before.join(", ")}`);
    on_teardown(() => chrome(`(async () => { const search = ${SEARCH}; for (const [index, name] of ${JSON.stringify(before)}.entries()) await search.moveEngine(search.getEngineByName(name), index); })()`));
    await in_selected_page(`(win) => { win.document.querySelector("#engineList").scrollIntoView({ block: "center" }); return true; }`);
    await focus_page();
    await start_hints([";", "g", "g"], ";gg");
    await pick(engine_handle(0), "the first engine's handle");
    await wait_target_pass(";gg on about:preferences");
    await pick(engine_item(-1), "the last engine");
    await sleep(MARK_MS);
    expect(JSON.stringify(await engine_names()) === JSON.stringify(before), "the drop ran with no Enter");
    await press_keys("-k", "Return");
    // The drop lands at the target's middle, which the list reads as just before or after it.
    await poll_until("the first engine to move beside the last", async () => (await engine_names()).indexOf(before[0]) >= before.length - 2, { timeout_ms: 5000 });
    await poll_until("the drop notice", async () => (await bar_message()) === "Grab dropped", { timeout_ms: 5000 });
  });

  await tab_case(";gg on about:addons refuses with a notice, since nothing there takes a drag, and leaves no key held", async () => {
    await home("gr_addons");
    await open_tab("about:addons");
    await focus_page();
    await press_keys(";", "g", "g");
    await poll_until("the refusal notice", async () => (await bar_message()) === "This page ignores a synthetic drag", { timeout_ms: 5000 });
    await poll_until("the hold to go", async () => (await chrome(`(async () => Services.desertfox_browser_module.keys_held_by(${W}) ?? null)()`)) === null, { timeout_ms: 3000 });
  });

  await tab_case(";gg on a restricted host drags a list item onto another through the frame script, after the user's Enter", async () => {
    await home("gr_restricted");
    await open_tab(`${origin}/sortable`);
    await poll_until("the list to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.getElementById("i3")`), { timeout_ms: 10000 });
    await focus_page();
    const order = () => in_selected_page(`(win) => [...win.document.querySelectorAll("li")].map((item) => item.id).join(",")`);
    await start_hints([";", "g", "g"], ";gg");
    await pick(`(win) => win.document.getElementById("i1")`, "i1");
    await wait_target_pass(";gg on a restricted host");
    await pick(`(win) => win.document.getElementById("i3")`, "i3");
    await sleep(MARK_MS);
    expect((await order()) === "i1,i2,i3", `the drop ran with no Enter: ${await order()}`);
    await press_keys("-k", "Return");
    await poll_until("i1 to move after i3", async () => (await order()) === "i2,i3,i1", { timeout_ms: 5000 });
    await poll_until("the drop notice", async () => (await bar_message()) === "Grab dropped", { timeout_ms: 5000 });
  });

  async function open_sortable(name) {
    await home(name);
    await open_tab(`${origin}/sortable`);
    await poll_until("the list to load", () => in_selected_page(`(win) => win.document.readyState === "complete" && !!win.document.getElementById("i3")`), { timeout_ms: 10000 });
    await focus_page();
    return () => in_selected_page(`(win) => [...win.document.querySelectorAll("li")].map((item) => item.id).join(",")`);
  }

  await tab_case(";ga on a restricted host grabs from every element, then drops on the user's Enter", async () => {
    const order = await open_sortable("gr_every");
    await start_hints([";", "g", "a"], ";ga");
    await pick(`(win) => win.document.getElementById("i1")`, "i1");
    await wait_target_pass(";ga on a restricted host");
    await pick(`(win) => win.document.getElementById("i3")`, "i3");
    await sleep(MARK_MS);
    expect((await order()) === "i1,i2,i3", `the drop ran with no Enter: ${await order()}`);
    await press_keys("-k", "Return");
    await poll_until("i1 to move after i3", async () => (await order()) === "i2,i3,i1", { timeout_ms: 5000 });
  });

  await tab_case(";Gg on a restricted host moves the item with j and drops it on the user's Enter, and ] steps", async () => {
    const order = await open_sortable("gr_move");
    await start_hints([";", "G", "g"], ";Gg");
    await pick(`(win) => win.document.getElementById("i1")`, "i1");
    await wait_grab_mode(";Gg on a restricted host");
    // 3 px doubled four times is 48 px, and two steps down put the pointer over i3.
    // The bar shows one notice per tab in 250 ms and drops the rest, so each press waits for its own notice.
    for (const px of [6, 12, 24, 48]) {
      await sleep(300);
      await press_keys("-k", "bracketright");
      await poll_until(`the ${px} px step notice`, async () => (await bar_message()) === `Grab step ${px} px`, { timeout_ms: 5000 });
    }
    await press_keys("j", "j");
    await sleep(300);
    expect((await order()) === "i1,i2,i3", `the move dropped with no Enter: ${await order()}`);
    await press_keys("-k", "Return");
    await poll_until("i1 to move after i3", async () => (await order()) === "i2,i3,i1", { timeout_ms: 5000 });
    await poll_until("the drop notice", async () => (await bar_message()) === "Grab dropped", { timeout_ms: 5000 });
    await wait_no_grab_mode("the drop");
  });

  await tab_case(";Gg on a restricted host puts the item back on Escape and on a tab switch, and leaves no key claimed", async () => {
    const order = await open_sortable("gr_cancel");
    for (const end of ["Escape", "tab switch"]) {
      await start_hints([";", "G", "g"], `;Gg before ${end}`);
      await pick(`(win) => win.document.getElementById("i1")`, "i1");
      await wait_grab_mode(`;Gg before ${end}`);
      for (let index = 0; index < 4; index++) await press_keys("-k", "bracketright");
      await press_keys("j", "j");
      if (end === "Escape") await press_keys("-k", "Escape");
      else await chrome(`(async () => { const g = ${W}.gBrowser; const here = g.selectedTab; g.selectedTab = g.tabs[0]; await new Promise((resolve) => setTimeout(resolve, 200)); g.selectedTab = here; })()`);
      await wait_no_grab_mode(end);
      await focus_page();
      await press_keys("-k", "Return");
      await sleep(300);
      expect((await order()) === "i1,i2,i3", `${end} left the item dropped: ${await order()}`);
    }
  });

  await tab_case(";Gg on about:preferences moves a search engine's handle with j and drops it on the user's Enter", async () => {
    await home("gr_prefs_move");
    await open_tab("about:preferences#search");
    await poll_until("the engine list", () => in_selected_page(`(win) => (${ENGINE_ITEMS})(win).length >= 3 && !!(${engine_handle(0)})(win)`), { timeout_ms: 10000 });
    const before = await engine_names();
    on_teardown(() => chrome(`(async () => { const search = ${SEARCH}; for (const [index, name] of ${JSON.stringify(before)}.entries()) await search.moveEngine(search.getEngineByName(name), index); })()`));
    await in_selected_page(`(win) => { win.document.querySelector("#engineList").scrollIntoView({ block: "center" }); return true; }`);
    await focus_page();
    await start_hints([";", "G", "g"], ";Gg");
    await pick(engine_handle(0), "the first engine's handle");
    await wait_grab_mode(";Gg on about:preferences");
    // The rows are about 40 px apart, so 24 px steps reach the last engine in a few moves.
    for (let index = 0; index < 3; index++) await press_keys("-k", "bracketright");
    const rows = before.length;
    for (let index = 0; index < rows * 2; index++) await press_keys("j");
    await sleep(300);
    expect(JSON.stringify(await engine_names()) === JSON.stringify(before), "the move dropped with no Enter");
    await press_keys("-k", "Return");
    await poll_until("the first engine to move down", async () => (await engine_names()).indexOf(before[0]) > 0, { timeout_ms: 5000 });
    await wait_no_grab_mode("the drop");
  });
}
