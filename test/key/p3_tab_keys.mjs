// The default t, x and r groups, where plain t, x and r are prefixes only, and Ctrl+A / Ctrl+X on the number in the address.
import { CTRL } from "./harness.mjs";

export const areas = ["tabs", "keys"];

export async function run_cases({ run_case, setup, expect, open_page, press_keys, settle_focus, expect_absent, wait_cmdline, close_cmdline, events, wait_event, scroll_delta_by_press, wait_active_tab }) {
  const panel_event = (event) => event.type === "whichkey" && event.page_id === "d_reload" && event.value !== "";
  await setup("open page d_reload", () => open_page("page", "d_reload", { new_tab: true }));

  await run_case("rr reloads the page", async () => {
    const mark = events.length;
    await press_keys("rr");
    await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === "d_reload", "d_reload to load again after rr");
    await settle_focus();
  });

  await run_case("tt opens the command line for its prompt without opening a tab", async () => {
    const mark = events.length;
    await press_keys("tt");
    await wait_cmdline((line) => line.open, "the command line to open after tt");
    await close_cmdline();
    await expect_absent(mark, "d_reload", (event) => event.type === "visibility" || event.type === "tree_read", "tt switched tabs or loaded a page");
  });

  await run_case("xx closes the tab", async () => {
    await open_page("page", "d_close", { new_tab: true });
    await press_keys("xx");
    const shown_page_id = await wait_active_tab((page_id) => page_id !== undefined && page_id !== "d_close", "another tab after xx");
    await settle_focus();
    expect(await scroll_delta_by_press(shown_page_id, ["j"]) > 0, "the tab left after xx does not take keys");
  });

}
