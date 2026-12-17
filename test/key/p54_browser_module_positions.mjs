// The marks and the jump list of the browser module (browser_module/desertfox-page-keys.js) on a page with no DesertFox page code: a host of Firefox's restricted list (a localhost name, offline) and about:preferences.
// m and ' set and jump to marks, and G and gg leave places that <C-o> and <C-i> (and [j and ]j) walk. The extension's own stores keep them, so the keys run on the same marks as on a web page. The mark steps, unknown marks and global marks are covered by test/browser_module/commands.test.ts and test/background.
// The page's own listener records each key it sees, so a key the module took shows nothing there.
import { createServer } from "node:http";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs"];

const HOST = "positions.desertfox.test";
const RESTRICTED_PREF = "extensions.webextensions.restrictedDomains";
const TEST_PREFS = [RESTRICTED_PREF, "network.dns.localDomains", "dom.security.https_first"];
const STATE_KEY = "desertfox_browser_module_state";
const CTRL_O = ["-M", "ctrl", "o", "-m", "ctrl"];
const CTRL_I = ["-M", "ctrl", "i", "-m", "ctrl"];
const CTRL_D = ["-M", "ctrl", "d", "-m", "ctrl"];
const MOTION_PREF = "ui.prefersReducedMotion";

// Three headings far apart, so every place is a clear offset.
const positions_page = `<!doctype html><html><head><meta charset="utf-8"><title>Positions</title><style>body { margin: 0 } .gap { height: 1200px }</style></head><body>
<h1 id="h1">Top of the page</h1>
<div class="gap"></div>
<h2 id="h2">Second heading</h2>
<div class="gap"></div>
<h2 id="h3">Third heading</h2>
<div class="gap"></div>
</body></html>`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, open_tab, focus_page, in_selected_page, close_selected_tab, session_value } = steps;

  const server = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(positions_page));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => server.close(resolve)));
  const page_url = `http://${HOST}:${server.address().port}/positions`;

  await setup("turn the module on and restrict the test host", async () => {
    const saved = await chrome(`(async () => Object.fromEntries(${JSON.stringify(TEST_PREFS)}.map((name) => [name, Services.prefs.prefHasUserValue(name) ? Services.prefs.getPrefType(name) === Services.prefs.PREF_BOOL ? Services.prefs.getBoolPref(name) : Services.prefs.getStringPref(name) : null])))()`);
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
    await poll_until("the tree to hold the mark keys", async () => {
      const state = await session_value(STATE_KEY);
      return state?.tree?.children?.m?.children?.[""]?.native === "mark.add" && state.tree.children["<C-o>"]?.native === "page.jump";
    }, { timeout_ms: 8000 });
  });

  const scroll_y = () => in_selected_page(`(win) => Math.round(win.scrollY)`);
  const at = async (target, what) => {
    await poll_until(`${what}: scrollY near ${target}`, async () => Math.abs((await scroll_y()) - target) <= 3, { timeout_ms: 5000 });
  };
  const bottom = () => in_selected_page(`(win) => Math.round(win.document.scrollingElement.scrollHeight - win.innerHeight)`);
  const watch_page_keys = () => in_selected_page(`(win) => { win.document.documentElement.dataset.seen = ""; win.addEventListener("keydown", (event) => { win.document.documentElement.dataset.seen += event.key; }, true); return true; }`);
  // A modifier key reaches the page as a keydown of its own, so a typed capital or a Ctrl chord shows "Shift" or "Control".
  const seen_keys = async () => (await in_selected_page(`(win) => win.document.documentElement.dataset.seen`)).replaceAll("Shift", "").replaceAll("Control", "");
  // Marks belong to an address and outlast a tab, so each case opens its own address.
  const open_page = async (name) => {
    await open_tab(`${page_url}?${name}`, { loaded: (spec) => spec.includes(HOST) });
    await focus_page();
    await sleep(500);
  };

  await run_case("ma, G and 'a return to the mark, '' goes back and forth, and the page sees none of the keys", async () => {
    try {
      await open_page("marks");
      await watch_page_keys();
      await press_keys("]", "h");
      await press_keys("]", "h");
      await poll_until("]]h to scroll to the second heading", async () => (await scroll_y()) > 500, { timeout_ms: 5000 });
      await sleep(300);
      const mark_y = await scroll_y();
      await press_keys("m", "a");
      await press_keys("G");
      const end_y = await bottom();
      await at(end_y, "G");
      await press_keys("'", "a");
      await at(mark_y, "'a");
      await press_keys("'", "'");
      await at(end_y, "'' back to where 'a left");
      await press_keys("'", "'");
      await at(mark_y, "'' again");
      await press_keys("`", "a");
      await at(mark_y, "`a");
      expect((await seen_keys()) === "", `the page saw ${JSON.stringify(await seen_keys())}`);
    } finally {
      await close_selected_tab();
    }
  });

  await run_case("G and gg leave places that <C-o> and <C-i> walk, and [j and ]j do the same", async () => {
    try {
      await open_page("jumps");
      await watch_page_keys();
      await press_keys("G");
      const end_y = await bottom();
      await at(end_y, "G");
      await press_keys(...CTRL_O);
      await at(0, "<C-o> back to the top");
      await press_keys(...CTRL_I);
      await at(end_y, "<C-i> forward to the bottom");
      await press_keys("[", "j");
      await at(0, "[j");
      await press_keys("]", "j");
      await at(end_y, "]j");
      await press_keys("g", "g");
      await at(0, "gg");
      await press_keys(...CTRL_O);
      await at(end_y, "<C-o> after gg goes to the place gg left");
      expect((await seen_keys()) === "", `the page saw ${JSON.stringify(await seen_keys())}`);
    } finally {
      await close_selected_tab();
    }
  });

  await run_case("on about:preferences a mark returns to its offset", async () => {
    try {
      await open_tab("about:preferences");
      await poll_until("about:preferences to draw", async () => (await in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`)) === true, { timeout_ms: 8000 });
      await focus_page();
      await press_keys(",", "b");
      const box_offset = () => in_selected_page(`(win) => { const doc = win.document; let best = null; for (const node of doc.querySelectorAll("*")) { if (node.scrollHeight - node.clientHeight > 50 && /auto|scroll/.test(win.getComputedStyle(node).overflowY) && (!best || node.clientHeight * node.clientWidth > best.clientHeight * best.clientWidth)) best = node; } return Math.round((best ?? doc.scrollingElement).scrollTop); }`);
      await press_keys("G");
      await poll_until("G to scroll about:preferences", async () => (await box_offset()) > 100, { timeout_ms: 6000 });
      await sleep(300);
      const end_y = await box_offset();
      await press_keys("m", "p");
      await press_keys("g", "g");
      await poll_until("gg to scroll back", async () => (await box_offset()) < 5, { timeout_ms: 6000 });
      await press_keys("'", "p");
      await poll_until("'p to return to the mark", async () => Math.abs((await box_offset()) - end_y) <= 3, { timeout_ms: 6000 });
    } finally {
      await close_selected_tab();
    }
  });

  // A first C-d on about:preferences scrolls smoothly, or in one jump while the page's window asks for reduced motion. The scroll events of the box show which: one jump is one event, a glide is several.
  await run_case("on about:preferences C-d glides, and jumps at once under reduced motion", async () => {
    const pref = (name, set) => chrome(`(async () => { ${set === undefined ? `Services.prefs.clearUserPref("${name}")` : `Services.prefs.setIntPref("${name}", ${set})`}; })()`);
    on_teardown(() => pref(MOTION_PREF, undefined));
    await chrome(`(async () => Services.prefs.setBoolPref("general.smoothScroll", true))()`);
    on_teardown(() => chrome(`(async () => Services.prefs.setBoolPref("general.smoothScroll", false))()`));
    try {
      await open_tab("about:preferences");
      await poll_until("about:preferences to draw", async () => (await in_selected_page(`(win) => win.document.readyState === "complete" && (win.document.body?.textContent?.length ?? 0) > 20`)) === true, { timeout_ms: 8000 });
      await focus_page();
      const watch = () => in_selected_page(`(win) => { win.__df_scroll_tops = []; if (win.__df_scroll_watch) return; win.__df_scroll_watch = true; win.document.addEventListener("scroll", (event) => win.__df_scroll_tops.push(Math.round(event.target.scrollTop ?? event.target.scrollingElement?.scrollTop ?? 0)), true); }`);
      const jumps = async (what) => {
        await watch();
        await press_keys(...CTRL_D);
        await poll_until(`${what}: the scroll to move`, async () => (await in_selected_page(`(win) => win.__df_scroll_tops.length`)) > 0, { timeout_ms: 6000 });
        await sleep(1200);
        const tops = await in_selected_page(`(win) => win.__df_scroll_tops`);
        return { events: tops.length, moved: tops.at(-1) > 0 };
      };
      await pref(MOTION_PREF, 1);
      const reduced = await jumps("reduced motion");
      expect(reduced.moved && reduced.events === 1, `under reduced motion C-d took ${reduced.events} scroll events, not one jump`);
      await press_keys("g", "g");
      await sleep(1200);
      await pref(MOTION_PREF, 0);
      const allowed = await jumps("motion allowed");
      expect(allowed.moved && allowed.events > 1, `with motion allowed C-d took ${allowed.events} scroll events, not a glide`);
    } finally {
      await close_selected_tab();
    }
  });
}
