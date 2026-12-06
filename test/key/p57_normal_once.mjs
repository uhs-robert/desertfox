// The one-shot normal prefix <A-o> (`mode.normal_once`) in a field: Alt+O then v opens caret mode, and the Escape of caret mode puts the focus back in the field.
import { ALT } from "./harness.mjs";

export const areas = ["keys", "whichkey"];

export async function run_cases({ run_case, open_page, press_keys, wait_event, wait_takes_keys, events, poll_until, in_active_tab }) {
  const wait_badge = (mark, page_id, label) => wait_event(mark, (event) => event.type === "indicator" && event.page_id === page_id && event.label === label, `${label} on ${page_id}`);
  const open_with_field = async (page_id) => {
    await open_page("page", page_id, { new_tab: true });
    await in_active_tab(`document.body.insertAdjacentHTML("afterbegin", '<input id="p57_input">'); 0`);
    const mark = events.length;
    await in_active_tab(`document.getElementById("p57_input").focus(); 0`);
    await wait_badge(mark, page_id, "INSERT");
    await wait_takes_keys(page_id);
  };

  await run_case("in a field, Alt+O then v opens caret mode, and its Escape puts the focus back in the field", async () => {
    await open_with_field("p57_caret");
    let mark = events.length;
    await press_keys(...ALT("o"), "v");
    await wait_badge(mark, "p57_caret", "CARET");
    mark = events.length;
    await press_keys("-k", "Escape");
    await poll_until("the field to hold the focus again", async () => (await in_active_tab(`document.activeElement?.id`)) === "p57_input");
    await wait_badge(mark, "p57_caret", "INSERT");
  });
}
