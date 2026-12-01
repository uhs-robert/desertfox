// Key test cases of `.` (repeat). run.mjs calls run_cases with its helpers.
import { evaluate_in_background } from "./rdp.mjs";

export const areas = ["keys", "scroll", "bundles"];

export async function run_cases({ rdp, extension_id, run_case, press_keys, poll_until, settle_focus, in_background, hint_label_count, open_page, wait_event, find_event, events, expect }) {
  const close_tabs_with = (text) => evaluate_in_background(rdp, extension_id, `(async () => { for (const tab of await browser.tabs.query({})) if (tab.url.includes(${JSON.stringify(text)})) await browser.tabs.remove(tab.id); })()`);
  const loaded = (page_id) => (event) => event.type === "tree_read" && event.page_id === page_id;
  const wait_for_labels = (what) => poll_until(`the hint labels after ${what}`, async () => (await hint_label_count()) > 0);

  // The pick navigates this tab, which can end the content script before it re-records anything, so the router must not store the open.
  await run_case("an f pick that leaves the page then . shows hints again, and does not reopen the address", async () => {
    await open_page("hints", "rp_here", { new_tab: true });
    let mark = events.length;
    await press_keys("f");
    await wait_for_labels("f");
    await press_keys("a");
    await wait_event(mark, loaded("hint_one"), "this tab to load the first link");
    await evaluate_in_background(rdp, extension_id, `(async () => { const [tab] = await browser.tabs.query({ active: true, currentWindow: true }); await browser.tabs.goBack(tab.id); })()`);
    await poll_until("the tab to be back on rp_here", async () => (await evaluate_in_background(rdp, extension_id, `browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.url.includes("id=rp_here") && tab.status === "complete")`)) === true, { timeout_ms: 8000 });
    await settle_focus();
    mark = events.length;
    await press_keys(".");
    await wait_for_labels(".");
    await press_keys("s");
    await wait_event(mark, loaded("hint_two"), "the second link to load after . and a label");
    expect(!find_event(mark, loaded("hint_one")), ". reopened the address instead of showing hints");
    await close_tabs_with("hint_two");
    await close_tabs_with("rp_here");
  });
  const in_active_page = async (code) => (await in_background(`browser.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => browser.tabs.executeScript(tab.id, { code: ${JSON.stringify(code)} }))`))[0];
  const field_value = () => in_active_page(`document.getElementById("paste_target").value`);
  const focused_id = () => in_active_page(`document.activeElement.id`);
  const clear_field = () => in_active_page(`document.getElementById("paste_target").value = ""; 0`);
  const wait_for_field_focus = () => poll_until("the field to take focus", async () => (await focused_id()) === "paste_target");
  const escape_from_field = async (what) => {
    await press_keys("-k", "Escape");
    await poll_until(`Escape to leave the field (${what})`, async () => (await focused_id()) !== "paste_target");
  };

  // The text recorder lives in the lazy text bundle. gi is the entry, so the replay focuses the field again, and a count types the text that many times.
  await run_case("gi, typed text and Escape, then . and 3. type the text again into the field", async () => {
    await open_page("caret", "rp_text", { new_tab: true });
    await press_keys("gi");
    await wait_for_field_focus();
    await press_keys("ab");
    await poll_until("the field to hold ab", async () => (await field_value()) === "ab");
    await escape_from_field("first");
    await clear_field();
    await press_keys(".");
    await poll_until("the replay to type ab", async () => (await field_value()) === "ab");
    await escape_from_field("replay");
    await clear_field();
    await press_keys("3.");
    await poll_until("3. to type ab three times, and not nine", async () => (await field_value()) === "ababab");
    await close_tabs_with("rp_text");
  });

  // A field focused by script has no entry command, so the replay types into the field the last Escape left. A contenteditable takes the text the same way.
  await run_case("text typed in a contenteditable is typed again by . into the field Escape left", async () => {
    await open_page("caret", "rp_editable", { new_tab: true });
    await in_active_page(`document.body.insertAdjacentHTML("beforeend", '<div id="rp_ce" contenteditable="true"></div>'); document.getElementById("rp_ce").focus(); 0`);
    await poll_until("the contenteditable to take focus", async () => (await focused_id()) === "rp_ce");
    await press_keys("hi");
    await poll_until("the contenteditable to hold hi", async () => (await in_active_page(`document.getElementById("rp_ce").innerText`)) === "hi");
    await press_keys("-k", "Escape");
    await poll_until("Escape to leave the contenteditable", async () => (await focused_id()) !== "rp_ce");
    await in_active_page(`document.getElementById("rp_ce").innerText = ""; 0`);
    await press_keys(".");
    await poll_until("the replay to type hi", async () => (await in_active_page(`document.getElementById("rp_ce").innerText`)) === "hi");
    await close_tabs_with("rp_editable");
  });
}
