// Key test cases of piece P2 (prompts). run.mjs calls run_cases with its helpers.
// `ge = ":open"` in the test keymap carries an explicit prompt, so the router opens the command line with `open ` typed in.
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["cmdline", "keys"];

export async function run_cases({ rdp, extension_id, run_case, press_keys, open_page, wait_event, wait_cmdline, poll_until, settle_focus, barrier, events, expect, url_of, run_line, type_in_line }) {
  const loaded = (page_id) => (event) => event.type === "tree_read" && event.page_id === page_id;
  const history = () => evaluate_in_background(rdp, extension_id, `(async () => (await browser.storage.local.get("desertfox_cmdline_history")).desertfox_cmdline_history ?? [])()`);
  const loads_of = (mark, page_id) => events.slice(mark).filter(loaded(page_id)).length;
  // After the command ran, one more key on the new page shows that no second load was on its way.
  const expect_one_load = async (mark, page_id, message) => {
    await settle_focus();
    await barrier(page_id);
    expect(loads_of(mark, page_id) === 1, message);
  };
  await open_page("page", "p2_start", { new_tab: true });

  await run_case("Enter on a typed value after ge runs once and records the line", async () => {
    await press_keys("ge");
    await wait_cmdline((line) => line.open && line.value === "open ", "the line to open with open typed in");
    const mark = events.length;
    await type_in_line(url_of("page", "p2_target"));
    await press_keys("-k", "Return");
    await wait_event(mark, loaded("p2_target"), "the typed address to load");
    await poll_until("the line in the history", async () => (await history()).some((line) => line.includes("p2_target")));
    await expect_one_load(mark, "p2_target", "the page loaded more than once");
  });

  await run_case("a typed command that lacks its value shows the error, stays open and then submits once", async () => {
    await open_page("page", "p2_pre", { new_tab: false });
    const before = (await history()).length;
    await run_line(":open");
    await wait_cmdline((line) => line.open && line.note !== "", "the error under the line");
    expect((await history()).length === before, "the incomplete line was recorded or run");
    const mark = events.length;
    // Still open: the next characters go to the same line and Enter submits it.
    await type_in_line(` ${url_of("page", "p2_filled")}`);
    await press_keys("-k", "Return");
    await wait_event(mark, loaded("p2_filled"), "the completed line to run");
    await expect_one_load(mark, "p2_filled", "the completed line ran more than once");
  });
}
