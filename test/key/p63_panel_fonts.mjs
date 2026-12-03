// Key test cases of the Reticle panel faces: the which-key panel's closed shadow root draws the packaged faces that the content script added to the page's font set from raw bytes, under private family names.
// Three pages: no CSP, `font-src 'none'` and `default-src 'self'`. The page runs a spy script (/font_spy.js) that posts everything it can see of fonts and extension addresses.
import { evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["whichkey", "ui"];

const MOTION_PREF = "ui.prefersReducedMotion";

// The server sets the same policy by page id (FONT_PAGE_POLICIES in server.mjs).
const POLICIES = [
  ["open", "no CSP", 0],
  ["font_src_none", "font-src 'none'", 0],
  ["default_self", "default-src 'self'", 0],
  ["reduced_motion", "no CSP and reduced motion", 1],
];

export async function run_cases(context) {
  const { rdp, run_case, press_keys, open_page, wait_event, events, expect, sleep, in_active_tab, in_background, on_teardown, poll_until, send_keys, run_line, wait_cmdline } = context;
  on_teardown(() => evaluate_in_chrome(rdp, `Services.prefs.clearUserPref(${JSON.stringify(MOTION_PREF)})`));
  const extension_host = new URL(await in_background(`browser.runtime.getURL("")`)).host;
  // Read from the content script, which sees the closed root. The canvas widths prove the faces are in use: each differs from the width of the fallback family alone.
  const panel_view = () => in_active_tab(`(() => {
    const host = [...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"));
    const root = host?.openOrClosedShadowRoot;
    const family = (selector) => { const node = root?.querySelector(selector); return node ? getComputedStyle(node).fontFamily : null; };
    const width = (font, text) => { const context = document.createElement("canvas").getContext("2d"); context.font = font; return context.measureText(text).width; };
    const faces = [...document.fonts].map((face) => ({ family: face.family, status: face.status }));
    return {
      open: Boolean(root),
      key_family: family(".key"),
      chip_family: family(".chip"),
      faces,
      mono_in_use: width('14px desertfox-reticle-mono, monospace', "MWiMWi") !== width('14px monospace', "MWiMWi"),
      sans_in_use: width('14px desertfox-reticle-sans, serif', "MWiMWi") !== width('14px serif', "MWiMWi"),
    };
  })()`);
  // One sample per animation frame: whether the panel host was on the page and not hidden while a face was still missing.
  const start_frame_sampler = () => in_active_tab(`(() => {
    const sample = (globalThis.desertfox_font_frames = { frames: 0, bare_frames: 0 });
    const loaded = (family) => [...document.fonts].some((face) => face.family === family && face.status === "loaded");
    const step = () => {
      const host = [...document.documentElement.children].find((child) => child.hasAttribute("data-desertfox-whichkey"));
      sample.frames++;
      if (host && host.style.visibility !== "hidden" && !(loaded("desertfox-reticle-mono") && loaded("desertfox-reticle-sans"))) sample.bare_frames++;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  })()`);
  const read_frame_sampler = () => in_active_tab(`globalThis.desertfox_font_frames`);
  const last_spy = (page_id) => events.filter((event) => event.type === "font_spy" && event.page_id === page_id).at(-1);
  const open_panel = async (page_id) => {
    const mark = events.length;
    await press_keys("g");
    await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === page_id && event.value !== "", "the which-key panel");
  };

  await run_line(":set -t ui_style reticle");
  await wait_cmdline((state) => !state.open, "the command line to close");
  await sleep(300);

  for (const [name, policy, reduced_motion] of POLICIES) {
    await run_case(`panel faces: the Reticle faces draw on a page with ${policy}, with no frame in the fallback face and no extension address in the page`, async () => {
      await evaluate_in_chrome(rdp, `Services.prefs.setIntPref(${JSON.stringify(MOTION_PREF)}, ${reduced_motion})`);
      const page_id = `fp_${name}`;
      await open_page("font_page", page_id, { new_tab: true });
      await sleep(400);
      await start_frame_sampler();
      await open_panel(page_id);
      await poll_until("the faces to be in use", async () => { const view = await panel_view(); return view.mono_in_use && view.sans_in_use; }, { timeout_ms: 5000 });
      await sleep(400);
      const view = await panel_view();
      const sample = await read_frame_sampler();
      await send_keys("-k", "Escape");
      await sleep(300);
      // A second open on the same page reuses the faces.
      await open_panel(page_id);
      const second = await panel_view();
      await send_keys("-k", "Escape");
      await sleep(300);
      const spy = last_spy(page_id);
      const spy_text = spy?.text ?? "";
      expect(view.key_family.startsWith("desertfox-reticle-mono"), `the row font was ${view.key_family}`);
      expect(view.chip_family.startsWith("desertfox-reticle-sans"), `the chip font was ${view.chip_family}`);
      expect(view.mono_in_use && view.sans_in_use, `the faces were not in use: ${JSON.stringify(view)}`);
      expect(view.faces.length === 2 && view.faces.every((face) => face.status === "loaded"), `the font set was ${JSON.stringify(view.faces)}`);
      expect(second.faces.length === 2, `a second open added faces: ${JSON.stringify(second.faces)}`);
      expect(sample.frames > 3 && sample.bare_frames === 0, `${sample.bare_frames} of ${sample.frames} frames showed the panel before its faces were in the font set`);
      expect(spy !== undefined, "the spy page reported nothing");
      expect(!spy_text.includes("moz-extension") && !spy_text.includes(extension_host), "the page saw an extension address");
      expect(spy.view.html_has_extension_address === false, "the page's HTML held an extension address");
      expect(spy.view.violations.length === 0, `the page's policy reported ${JSON.stringify(spy.view.violations)}`);
    });
  }
}
