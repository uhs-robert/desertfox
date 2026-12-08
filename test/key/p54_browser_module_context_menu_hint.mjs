// The hint action `context_menu` (`;cl`) and the visual key `m` with the browser module on: a pick sends the element's center through the background, and Firefox's own context menu opens over that link. The request itself is checked in p54_browser_module_context_menu.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "hints", "caret"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, sleep, press_keys, open_page, hint_label_count, events, wait_event } = context;
  const steps = module_steps(context);
  const { chrome, close_selected_tab } = steps;

  const menu_state = () =>
    chrome(`(async () => {
      const w = ${W};
      return { state: w.document.getElementById("contentAreaContextMenu").state, link_url: w.gContextMenu?.linkURL ?? null, selected: w.gContextMenu?.isTextSelected ?? false };
    })()`);
  const close_menu = async () => {
    await chrome(`(async () => { ${W}.document.getElementById("contentAreaContextMenu").hidePopup(); })()`);
    await poll_until("the menu to close", async () => (await menu_state()).state === "closed", { timeout_ms: 3000 });
    await sleep(150);
  };

  await setup("turn the module on", () => steps.turn_on_module());

  // The fixture page /hints has a hidden link and a covered link before the visible links "one" and "two", labelled "a" and "s".
  await run_case(";cl a opens Firefox's own menu over the picked link", async () => {
    await open_page("hints", "p54_cm_hint", { new_tab: true });
    await steps.focus_page();
    await press_keys(";cl");
    await poll_until("the hint labels after ;cl", async () => (await hint_label_count()) > 0);
    await press_keys("a");
    await poll_until("Firefox's context menu to open", async () => (await menu_state()).state === "open", { timeout_ms: 4000 });
    const state = await menu_state();
    expect(state.link_url?.endsWith("/page?id=hint_one") === true, `the menu opened over ${state.link_url}`);
    await close_menu();
    await close_selected_tab();
  });

  // The fixture page /caret has the text "caret p7". The selection is the first word, and the menu offers the items for selected text.
  await run_case("m in visual mode opens Firefox's own menu on the selection and ends visual mode", async () => {
    await open_page("caret", "p54_cm_visual", { new_tab: true });
    await steps.focus_page();
    await press_keys("gV");
    let mark = events.length;
    await press_keys("ve");
    // This piece's pages report no mode badge, so visual mode shows as the page selection that it paints.
    await wait_event(mark, (event) => event.type === "selection" && event.page_id === "p54_cm_visual" && event.text !== "", "the visual selection before m");
    mark = events.length;
    await press_keys("m");
    await poll_until("Firefox's context menu to open", async () => (await menu_state()).state === "open", { timeout_ms: 4000 });
    expect((await menu_state()).selected === true, "the menu was not the menu of selected text");
    await close_menu();
    // In visual mode l would extend the selection and report it. In normal mode it moves nothing the page reports.
    mark = events.length;
    await press_keys("l");
    await sleep(1000);
    expect(!events.slice(mark).some((event) => event.type === "selection" && event.page_id === "p54_cm_visual"), "visual mode did not end: l changed the selection");
    await close_selected_tab();
  });
}
