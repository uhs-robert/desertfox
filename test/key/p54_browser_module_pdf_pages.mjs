// ]] and [[ on the PDF viewer (page.follow): one page, a count, and the ends, through DesertFox's page code with browser_module_pages on and through the browser module with it off. Any other locked page says that it has no such link, and a web page takes one link for a count, as before.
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
  const { run_case, setup, expect, poll_until, press_keys, sleep, run_line, open_page, wait_event, events, in_background } = context;
  const steps = module_steps(context);
  const { chrome, bar_message, open_tab, focus_page, in_selected_page, close_selected_tab, home, session_value } = steps;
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

  await setup("turn the module on", async () => {
    await steps.turn_on_module();
    await run_line(":set browser_bar true");
    await poll_until("the status bar", async () => (await chrome(`(async () => Services.wm.getMostRecentWindow("navigator:browser").document.getElementById("desertfox-statusbar")?.hasAttribute("data-on") === true)()`)) === true, { timeout_ms: 8000 });
  });

  for (const pages of [true, false]) {
    await run_case(`with browser_module_pages ${pages}, ]] and [[ move one page of a PDF, a count that many, and the ends stay`, async () => {
      await home(`bmp_pages_${pages}`);
      await set_pages(pages);
      if (!pages) await poll_until("the module's tree to hold ]]", async () => (await session_value(STATE_KEY))?.tree?.children?.["]"]?.children?.["]"]?.native === "page.follow");
      await open_pdf(pages);
      for (const [keys, from, to] of [["]]", 1, 2], ["[[", 4, 3], ["3]]", 1, 4], ["2[[", 5, 3], ["9]]", 4, PAGES], ["9[[", 3, 1], ["]]", PAGES, PAGES], ["[[", 1, 1], ["3]]", PAGES, PAGES]]) await page_becomes(keys, to, from);
      await close_selected_tab();
    });

    // English titles alone let the link search find the buttons, so the case takes the titles away.
    await run_case(`with browser_module_pages ${pages}, ]] and [[ move the PDF when its buttons have titles in no known language`, async () => {
      await home(`bmp_titles_${pages}`);
      await set_pages(pages);
      await open_pdf(pages);
      await in_selected_page(`(win) => { for (const id of ["next", "previous"]) { const button = win.document.getElementById(id); button.removeAttribute("data-l10n-id"); button.title = "zzz"; button.textContent = "zzz"; button.removeAttribute("aria-label"); } return true; }`);
      await page_becomes("]]", 3, 2);
      await page_becomes("[[", 1, 2);
      await close_selected_tab();
    });

    await run_case(`with browser_module_pages ${pages}, ]] moves the PDF with its toolbar hidden`, async () => {
      await home(`bmp_toolbar_${pages}`);
      await set_pages(pages);
      await open_pdf(pages);
      await in_selected_page(`(win) => { win.document.getElementById("toolbarContainer").style.display = "none"; return true; }`);
      await page_becomes("2]]", 3, 1);
      await close_selected_tab();
    });
  }

  await run_case("with browser_module_pages off, ]] and [[ on a locked page that is no PDF say that there is no such link", async () => {
    await home("bmp_notice");
    await set_pages(false);
    for (const [keys, text] of [["]]", "No next page link"], ["[[", "No previous page link"]]) {
      await open_tab("about:support");
      await focus_page();
      await press_keys(keys);
      await poll_until(`${keys} to say ${text}`, async () => ((await bar_message()) ?? "").startsWith(text), { timeout_ms: 6000 });
      await close_selected_tab();
    }
  });

  await run_case("on a web page ]] and [[ follow the rel links with the module on, and 3]] follows one link", async () => {
    const loaded = (page_id) => (event) => event.type === "tree_read" && event.page_id === page_id;
    for (const [keys, page_id] of [["]]", "follow_rel_next"], ["[[", "follow_rel_prev"], ["3]]", "follow_rel_next"]]) {
      await open_page("follow_rel", "follow_rel", { new_tab: false });
      const mark = events.length;
      await press_keys(keys);
      await wait_event(mark, loaded(page_id), `${page_id} after ${keys}`);
      await sleep(NO_EFFECT_MS);
      const trees = events.slice(mark).filter((event) => event.type === "tree_read").length;
      expect(trees === 1, `${keys} loaded ${trees} pages`);
      const address = await in_background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => tab.url)`);
      expect(address.includes(page_id), `${keys} ended on ${address}`);
    }
  });
}
