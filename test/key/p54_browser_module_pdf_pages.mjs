// ]] on the PDF viewer (page.follow) with its toolbar hidden, through DesertFox's page code with browser_module_pages on. The pages count, ends and notices are covered by test/next_page/pdf_pages.test.ts and test/browser_module/page_keys.test.ts.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { make_pdf, module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys"];

const CONFIG_SNAPSHOT_KEY = "desertfox_browser_module_snapshot_config";
const STATE_KEY = "desertfox_browser_module_state";
const PAGES = 6;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line } = context;
  const steps = module_steps(context);
  const { open_tab, focus_page, in_selected_page, close_selected_tab, home, session_value } = steps;
  const files_dir = mkdtempSync(join(tmpdir(), "desertfox-module-pdf-pages-"));
  writeFileSync(join(files_dir, "long.pdf"), make_pdf(PAGES), "latin1");
  const pdf_url = pathToFileURL(join(files_dir, "long.pdf")).href;

  const pdf_page = () => in_selected_page(`(win) => win.wrappedJSObject?.PDFViewerApplication?.pdfViewer?.currentPageNumber ?? null`);
  async function go_to(page) {
    await in_selected_page(`(win) => { win.wrappedJSObject.PDFViewerApplication.pdfViewer.currentPageNumber = ${page}; return true; }`);
    await poll_until(`the PDF to show page ${page}`, async () => (await pdf_page()) === page);
  }
  async function page_becomes(keys, wanted, from) {
    await go_to(from);
    await press_keys(keys);
    if (wanted !== from) {
      let seen;
      await poll_until(`${keys} to move from page ${from} to ${wanted}`, async () => (seen = await pdf_page()) === wanted, { timeout_ms: 4000 }).catch((error) => {
        throw new Error(`${error.message}: it is ${seen}`, { cause: error });
      });
    }
    // A page too many comes late.
    await sleep(NO_EFFECT_MS);
    expect((await pdf_page()) === wanted, `${keys} from page ${from} ended on ${await pdf_page()}, not ${wanted}`);
  }
  async function open_pdf(page_code) {
    await open_tab(pdf_url);
    await poll_until("the PDF to draw", () => in_selected_page(`(win) => win.wrappedJSObject?.PDFViewerApplication?.pdfViewer?.pagesCount === ${PAGES} && win.document.querySelectorAll(".textLayer span").length > 0`), { timeout_ms: 10000 });
    if (page_code) await poll_until("the page code to start", () => in_selected_page(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`), { timeout_ms: 8000 });
    else expect((await in_selected_page(`(win) => win.document.documentElement.hasAttribute("data-desertfox-tree-read-ms")`)) === false, "the page code runs with browser_module_pages off, so the case tests nothing of the module's");
    await focus_page();
  }
  async function set_pages(on) {
    await run_line(`:set browser_module_pages ${on}`);
    await poll_until(`the config snapshot with browser_module_pages ${on}`, async () => ((await session_value(CONFIG_SNAPSHOT_KEY))?.value?.settings?.browser_module_pages === true) === on);
  }

  await setup("turn the module on", () => steps.turn_on_module());

  await run_case("with browser_module_pages false, ]] and [[ move one page of a PDF, a count that many, and the ends stay", async () => {
    try {
      await home("bmp_pages_false");
      await set_pages(false);
      await poll_until("the module's tree to hold ]]", async () => (await session_value(STATE_KEY))?.tree?.children?.["]"]?.children?.["]"]?.native === "page.follow");
      await open_pdf(false);
      for (const [keys, from, to] of [["]]", 1, 2], ["[[", 4, 3], ["3]]", 1, 4], ["2[[", 5, 3], ["9]]", 4, PAGES], ["9[[", 3, 1], ["]]", PAGES, PAGES], ["[[", 1, 1], ["3]]", PAGES, PAGES]]) await page_becomes(keys, to, from);
    } finally {
      await close_selected_tab();
    }
  });

  await run_case("with browser_module_pages true, ]] moves the PDF with its toolbar hidden", async () => {
    await home("bmp_toolbar_true");
    await set_pages(true);
    await open_pdf(true);
    await in_selected_page(`(win) => { win.document.getElementById("toolbarContainer").style.display = "none"; return true; }`);
    await page_becomes("2]]", 3, 1);
    await close_selected_tab();
  });
}
