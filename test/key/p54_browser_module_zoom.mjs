// Zoom on the PDF viewer (browser_module/desertfox-zoom.js): the zoom keys run pdf.js's own steps, a level is refused with a toast, the browser's own zoom stays, and a web page zooms as ever.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { make_pdf, module_steps, NO_EFFECT_MS, panel_steps } from "./browser_module_steps.mjs";

export const areas = ["scroll", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const NO_LEVEL = "This page takes no zoom level.";
// PDF_LARGE_STEPS in src/commands/zoom.ts, which the test cannot import.
const LARGE_STEPS = 3;
// How pdf.js moves its scale for one step: a tenth more or less, rounded away from the start to a tenth.
const zoomed_in = (scale) => Math.ceil(Number((scale * 1.1).toFixed(2)) * 10) / 10;
const zoomed_out = (scale) => Math.floor(Number((scale / 1.1).toFixed(2)) * 10) / 10;
const steps_from = (scale, step, times) => (times === 0 ? scale : steps_from(step(scale), step, times - 1));

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, on_teardown, in_background } = context;
  const steps = module_steps(context);
  const panel = panel_steps(context, steps);
  const { chrome, bar_message, open_tab, focus_page, in_selected_page, close_selected_tab, home, session_value } = steps;
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-module-zoom-"));
  writeFileSync(join(files_dir, "long.pdf"), make_pdf(6), "latin1");
  const pdf_url = pathToFileURL(join(files_dir, "long.pdf")).href;

  const pdf_scale = () => in_selected_page(`(win) => { const viewer = win.wrappedJSObject?.PDFViewerApplication?.pdfViewer; return viewer ? { scale: viewer.currentScale, value: viewer.currentScaleValue } : null; }`);
  const browser_zoom = () => chrome(`(async () => ${W}.ZoomManager.getZoomForBrowser(${W}.gBrowser.selectedBrowser))()`);
  const near = (a, b) => Math.abs(a - b) < 0.01;
  async function scale_becomes(what, wanted) {
    let seen;
    await poll_until(`${what} to bring the scale to ${wanted}`, async () => near((seen = await pdf_scale())?.scale ?? 0, wanted), { timeout_ms: 4000 }).catch((error) => {
      throw new Error(`${error.message}: it is ${JSON.stringify(seen)}`, { cause: error });
    });
  }
  async function open_pdf() {
    await open_tab(pdf_url);
    await poll_until("the PDF to draw with its automatic scale", async () => (await pdf_scale())?.value === "auto" && (await in_selected_page(`(win) => win.document.querySelectorAll(".textLayer span").length > 0`)), { timeout_ms: 10000 });
    await focus_page();
    return (await pdf_scale()).scale;
  }
  async function set_pages(on) {
    await run_line(`:set browser_module_pages ${on}`);
    await poll_until(`the config snapshot with browser_module_pages ${on}`, async () => ((await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true) === on);
  }
  async function refused(what, before) {
    await poll_until(`${what} to show the refusal, not ${JSON.stringify(await bar_message())}`, async () => ((await bar_message()) ?? "").startsWith(NO_LEVEL), { timeout_ms: 6000 });
    await sleep(NO_EFFECT_MS);
    expect(near((await pdf_scale()).scale, before), `${what} moved the scale from ${before} to ${JSON.stringify(await pdf_scale())}`);
  }

  await setup("turn the module on with the bar", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_bar true");
    await poll_until("the status bar", async () => (await chrome(`(async () => ${W}.document.getElementById("desertfox-statusbar")?.hasAttribute("data-on") === true)()`)) === true, { timeout_ms: 8000 });
  });

  for (const pages of [false, true]) {
    await run_case(`with browser_module_pages ${pages}, zi, zo, 3zi, zm, zr and z= zoom the PDF and leave the browser's zoom`, async () => {
      await home(`bmz_steps_${pages}`);
      await set_pages(pages);
      const auto = await open_pdf();
      let scale = auto;
      for (const [keys, step, times] of [["zi", zoomed_in, 1], ["3zi", zoomed_in, 3], ["zo", zoomed_out, 1], ["zm", zoomed_in, LARGE_STEPS], ["zr", zoomed_out, LARGE_STEPS]]) {
        scale = steps_from(scale, step, times);
        await press_keys(keys);
        await scale_becomes(keys, scale);
        // A step too many comes late.
        await sleep(300);
        await scale_becomes(`${keys}, and nothing more,`, scale);
      }
      await press_keys("z=");
      await scale_becomes("z=", auto);
      expect((await pdf_scale()).value === "auto", `z= left the scale ${JSON.stringify(await pdf_scale())}`);
      expect((await browser_zoom()) === 1, `the browser's own zoom went to ${await browser_zoom()}`);
      await close_selected_tab();
    });
  }

  await run_case("zI, zO and zoom 1.5 on a PDF show the refusal and zoom nothing", async () => {
    await home("bmz_levels");
    await set_pages(false);
    // A tab of its own for each, so no refusal before it is left on the bar.
    const open_without_toast = async () => {
      const auto = await open_pdf();
      await poll_until("the bar to show no refusal", async () => !((await bar_message()) ?? "").startsWith(NO_LEVEL), { timeout_ms: 15000 });
      return auto;
    };
    for (const keys of ["zI", "zO"]) {
      const before = await open_without_toast();
      await press_keys(keys);
      await refused(keys, before);
    }
    const auto = await open_without_toast();
    await press_keys(":");
    await panel.wait_open(":");
    await press_keys("zoom 1.5");
    await panel.line_holds("zoom 1.5");
    await press_keys("-k", "Return");
    await refused("zoom 1.5", auto);
    for (let tab = 0; tab < 3; tab++) await close_selected_tab();
  });

  await run_case("a web page still zooms with the module on: zi, zm, zI and z=", async () => {
    await home("bmz_web");
    on_teardown(() => chrome(`(async () => { for (const w of Services.wm.getEnumerator("navigator:browser")) for (const tab of w.gBrowser.tabs) w.FullZoom.reset(tab.linkedBrowser); })()`));
    for (const [keys, level] of [["zi", 1.1], ["zm", 1.6], ["zI", 3], ["z=", 1], ["z=", 1]]) {
      await press_keys(keys);
      await poll_until(`${keys} to zoom the web page to ${level}`, async () => near(await browser_zoom(), level));
    }
  });

  await run_case("tabs.setZoom on a PDF changes nothing and gives no error, which the refusal without a module rests on", async () => {
    await home("bmz_readback");
    await open_pdf();
    const read = await in_background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(async ([tab]) => { const before = await browser.tabs.getZoom(tab.id); await browser.tabs.setZoom(tab.id, 1.5); return [before, await browser.tabs.getZoom(tab.id)]; })`);
    expect(read[0] === 1 && read[1] === 1, `getZoom read ${JSON.stringify(read)}`);
    await close_selected_tab();
  });
}
