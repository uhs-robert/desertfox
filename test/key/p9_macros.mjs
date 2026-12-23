// Macro recording: q<reg> starts, the badge says so in the page, q again stops and stores the steps in the register, and qA adds to a stored macro.

export const areas = ["keys", "whichkey"];

export async function run_cases({ run_case, open_page, poll_until, press_keys, hint_label_count, send_keys, sleep, tab_switch_mark, tabs_shown_since, expect, wait_event, events, in_active_tab, badge_is, settle_focus }) {
  const read_register = (name) => in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: ${JSON.stringify(name)} })`);
  const ids_of = async (name) => (await read_register(name))?.map?.((step) => step.id);

  await run_case("qa shows the recording badge, and q stops it and stores the keys pressed between", async () => {
    await open_page("page", "p9mac_one", { new_tab: true });
    await settle_focus();
    let mark = events.length;
    await press_keys("q", "a");
    await wait_event(mark, badge_is("p9mac_one", "NORMAL recording @a"), "the recording badge after qa");
    await press_keys("j", "G", "k");
    mark = events.length;
    await press_keys("q");
    await wait_event(mark, badge_is("p9mac_one", "NORMAL"), "the plain badge after q");
    await poll_until("register a to hold the two scrolls", async () => JSON.stringify(await ids_of("a")) === JSON.stringify(["scroll.lines", "scroll.to", "scroll.lines"]));
  });

  await run_case("Escape ends a hint pick that began while recording, and q still stops", async () => {
    await open_page("hints", "p9mac_hint", { new_tab: true });
    await settle_focus();
    let mark = events.length;
    await press_keys("q", "c");
    await wait_event(mark, badge_is("p9mac_hint", "NORMAL recording @c"), "the recording badge after qc");
    await press_keys("f");
    await poll_until("the hint labels after f", async () => (await hint_label_count()) > 0);
    await press_keys("-k", "Escape");
    await poll_until("the hint labels to go after Escape", async () => (await hint_label_count()) === 0);
    mark = events.length;
    await settle_focus();
    await press_keys("q");
    await wait_event(mark, badge_is("p9mac_hint", "NORMAL"), "the plain badge after q");
  });

  // Firefox itself answers "" from `.autocomplete` for these two tokens, which no fake field in a unit test does. The plain field shows that the recording takes typed text at all.
  await run_case("a macro holds no text typed in a one-time-code or a card security code field", async () => {
    await open_page("page", "p9mac_code", { new_tab: true });
    await settle_focus();
    const fields = [["plain", "off", "ok"], ["otp", "one-time-code", "482913"], ["csc", "cc-csc", "737"]];
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(fields.map(([id, autocomplete]) => `<input id="${id}" autocomplete="${autocomplete}">`).join(""))}); 0`);
    let mark = events.length;
    await press_keys("q", "s");
    await wait_event(mark, badge_is("p9mac_code", "NORMAL recording @s"), "the recording badge after qs");
    for (const [id, , typed] of fields) {
      await in_active_tab(`document.getElementById("${id}").focus(); 0`);
      await press_keys(typed);
      await poll_until(`${id} to hold the typed text`, async () => (await in_active_tab(`document.getElementById("${id}").value`)) === typed);
      await press_keys("-k", "Escape");
      await poll_until(`Escape to leave ${id}`, async () => (await in_active_tab(`document.activeElement.id`)) !== id);
    }
    mark = events.length;
    await press_keys("q");
    await wait_event(mark, badge_is("p9mac_code", "NORMAL"), "the plain badge after q");
    await poll_until("register s to hold the plain field's text", async () => (await read_register("s"))?.length > 0);
    const texts = (await read_register("s")).filter((step) => step.id === "text.insert").map((step) => step.args.text);
    expect(JSON.stringify(texts) === JSON.stringify(["ok"]), `register s holds the typed texts ${JSON.stringify(texts)}`);
  });
}
