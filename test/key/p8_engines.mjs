// Key test cases of the engines piece. run.mjs calls run_cases with its helpers.
// The test page has a host but is not a GitHub repo or a subreddit, so `{host}` engines are available there and `{repo}` ones are not.
// The engines and the sd, sk, sr, sf, sp keys come from run.mjs and config/keymap.d/70-engines.toml. The s/ keys come from the 80-site.toml that run.mjs writes.

import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["engines"];

export async function run_cases({ rdp, extension_id, run_case, press_keys, settle_focus, expect_absent, wait_cmdline, close_cmdline, open_page, wait_event, find_event, events, expect, run_line, type_in_line }) {
  const panel_event = () => (event) => event.type === "whichkey" && event.page_id === "eng" && event.value !== "";
  const loaded = (page_id) => (event) => event.type === "tree_read" && event.page_id === page_id;
  // Escape closes the panel, and the report of the closed panel says the key arrived.
  const close_panel = async () => {
    const mark = events.length;
    await press_keys("-k", "Escape");
    await wait_event(mark, (event) => event.type === "whichkey" && event.page_id === "eng" && event.value === "", "the panel to close");
  };

  await open_page("page", "eng", { new_tab: true });

  // Not Ctrl+A: that key is bound to url.increment, so it never selects the page text.
  const select_all = () => evaluate_in_background(rdp, extension_id, `(async () => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    await browser.tabs.executeScript(tab.id, { code: "getSelection().selectAllChildren(document.body)" });
  })()`);
  const tab_count = `(async () => (await browser.tabs.query({})).length)()`;

  await run_case("s// searches the current site with the selection", async () => {
    await open_page("page", "eng_site_sel", { new_tab: false });
    await select_all();
    const mark = events.length;
    await press_keys("s//");
    const result = await wait_event(mark, loaded("search_result"), "the site search page");
    expect(result.search.includes("q=site:127.0.0.1+"), `the page opened with ${result.search}`);
  });

  await run_case("s/h runs the engine of the page's host on the selection", async () => {
    await open_page("page", "eng_here_sel", { new_tab: false });
    await select_all();
    const mark = events.length;
    await press_keys("s/h");
    const result = await wait_event(mark, loaded("engine_here"), "the member engine page");
    expect(result.search.includes("q=127.0.0.1+") && decodeURIComponent(result.search).includes("eng_here_sel"), `the page opened with ${result.search}`);
  });

  await run_case("s/h with nothing selected opens the command line, and Enter runs the member", async () => {
    await open_page("page", "eng_here_empty", { new_tab: false });
    await press_keys("s/h");
    await wait_cmdline((line) => line.open, "the command line to open for s/h");
    const mark = events.length;
    await type_in_line("hello");
    await press_keys("-k", "Return");
    const result = await wait_event(mark, loaded("engine_here"), "the member engine page from the command line");
    expect(result.search.includes("q=127.0.0.1+hello"), `the page opened with ${result.search}`);
  });

  await run_case("a search key on the selection with nothing selected opens the command line", async () => {
    await open_page("page", "eng_prompt", { new_tab: false });
    await press_keys("sk");
    await wait_cmdline((line) => line.open, "the command line to open for sk");
    const mark = events.length;
    // The line is open before it takes keys, and a j pressed in that gap is lost. type_in_line waits until the line takes keys, and the j in the line value is the proof that the key went to the line and not to the page.
    await type_in_line("j");
    expect(!find_event(mark, (event) => event.type === "scroll" && event.page_id === "eng_prompt"), "j scrolled the page while the line was open");
    await press_keys("-M", "ctrl", "u", "-m", "ctrl");
    await close_cmdline();
  });

  // Alt+q is `search keysite` with no query: it opens the line with the page's query typed in. The duck engine of the test config is the results page: it reads back the q of /page?id=search_result.
  const alt_q = () => press_keys("-M", "alt", "q", "-m", "alt");
  const open_results_page = async (id) => {
    await open_page("page", id, { new_tab: false });
    const mark = events.length;
    await run_line(":search needle hay");
    await wait_event(mark, loaded("search_result"), "the results page");
    // The line that ran the search held the focus, so the page needs it back before it takes a key.
    await settle_focus();
  };

}
