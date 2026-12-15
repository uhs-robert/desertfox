// A half-typed insert mode sequence, with the test config's `[insert] zq`. The keys it holds type as text when the next key breaks it or when `timeoutlen` (1000 ms by default) passes, as in vim.
// A focus move, a blur and a mode change drop them. Text, email, textarea, contenteditable and number fields take them, and so do VIM [I] and the email field of vim_virtual.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT } from "./harness.mjs";

export const areas = ["keys", "vim"];

export async function run_cases({ config_copy, load_config_dir, setup, run_case, open_page, press_keys, in_active_tab, wait_takes_keys, poll_until, wait_event, events, expect, sleep }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const FIELDS = {
    text: `<input id="box">`,
    email: `<input id="box" type="email">`,
    textarea: `<textarea id="box"></textarea>`,
    contenteditable: `<div id="box" contenteditable="true" style="min-height: 2em"></div>`,
    number: `<input id="box" type="number">`,
  };
  const state = async () => JSON.parse(await in_active_tab(`(() => { const box = document.getElementById("box"); return JSON.stringify({ value: box.value ?? box.textContent, bad: box.validity?.badInput === true, two: document.getElementById("two").value, active: document.activeElement?.id ?? "" }); })()`));
  const value = async () => (await state()).value;
  // Well past the 1000 ms default, so a held key that would time out has done it.
  const PAST_TIMEOUT_MS = 1500;
  let count = 0;
  const open = async (kind = "text", vim = false) => {
    page_id = `ips${count++}`;
    await open_page("field", page_id, { new_tab: true });
    await wait_label(page_id, "INSERT");
    await wait_takes_keys(page_id);
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(`${FIELDS[kind]}<input id="two">`)}); document.getElementById("box").focus(); 0`);
    await wait_label(page_id, "INSERT");
    if (vim) {
      await press_keys(...ALT("n"));
      await wait_label(page_id, "VIM [N]");
      await press_keys("i");
      await wait_label(page_id, "VIM [I]");
    }
    return page_id;
  };
  const wait_value = (text) => poll_until(`the field to read "${text}"`, async () => (await value()) === text);
  // A held z has no visible sign: insert mode shows no which-key panel on a pause, and the page gets no key event for it. Its effect is that the field stays as it was while the sequence waits.
  // The check comes well inside the 1000 ms timeout.
  const HELD_CHECK_MS = 150;
  const press_held_z = async () => {
    const before = await value();
    await press_keys("z");
    await sleep(HELD_CHECK_MS);
    expect((await value()) === before, `z reached the field at once: "${await value()}"`);
  };
  // zq runs the which-key command, which lists the insert keys at once: the effect of the match.
  let page_id = "";
  const wait_match_panel = (mark) => wait_event(mark, (event) => event.type === "whichkey" && event.page_id === page_id && event.value !== "", "the which-key list that zq opens");

  for (const kind of ["text", "email", "textarea", "contenteditable"]) {
    await run_case(`${kind}: a key that breaks the sequence types the held z before it, so x z a gives xza`, async () => {
      await open(kind);
      await press_keys("x");
      await wait_value("x");
      await press_held_z();
      expect((await value()) === "x", "z typed while the sequence waited");
      await press_keys("a");
      await wait_value("xza");
    });
  }

  await run_case("number: a key that breaks the sequence types the held z, so the field holds 5z6 and reports bad input", async () => {
    await open("number");
    await press_keys("5");
    await wait_value("5");
    await press_held_z();
    await press_keys("6");
    await poll_until("the number field to hold 5z6, which it reports as bad input", async () => {
      const { value, bad } = await state();
      return value === "" && bad;
    });
  });

  await run_case("Space after a held z types both, with no hold", async () => {
    await open();
    await press_keys("z", "-k", "space");
    await wait_value("z ");
  });

  await run_case("a lone held z waits, then types once timeoutlen passes", async () => {
    await open();
    await press_keys("x");
    await wait_value("x");
    await press_held_z();
    expect((await value()) === "x", "z typed before the timeout");
    await sleep(PAST_TIMEOUT_MS);
    expect((await value()) === "xz", `the held z did not type after the timeout: "${await value()}"`);
  });

  await run_case("z then q within the timeout matches and types nothing", async () => {
    await open();
    await press_held_z();
    const mark = events.length;
    await press_keys("q");
    await wait_match_panel(mark);
    await sleep(PAST_TIMEOUT_MS);
    expect((await value()) === "", `the match typed "${await value()}"`);
  });

  await run_case("z, a pause past the timeout, then q types zq, as in vim", async () => {
    await open();
    await press_keys("z");
    await wait_value("z");
    await press_keys("q");
    await wait_value("zq");
  });

  await run_case("a focus move to another field while the timeout runs drops the held z", async () => {
    await open();
    await press_held_z();
    await in_active_tab(`document.getElementById("two").focus(); 0`);
    await sleep(PAST_TIMEOUT_MS);
    const after = await state();
    expect(after.value === "" && after.two === "" && after.active === "two", `the held z typed after the focus move: ${JSON.stringify(after)}`);
  });

  await run_case("a blur while the timeout runs drops the held z and leaves insert mode", async () => {
    await open();
    await press_held_z();
    await in_active_tab(`document.activeElement.blur(); 0`);
    await wait_label(page_id, "NORMAL");
    await sleep(PAST_TIMEOUT_MS);
    const after = await state();
    expect(after.value === "" && after.two === "", `the held z typed after the blur: ${JSON.stringify(after)}`);
  });

  for (const kind of ["text", "email"]) {
    await run_case(`VIM [I] in ${kind}: the held z times out into the text, and . repeats it`, async () => {
      await open(kind, true);
      await press_keys("x");
      await wait_value("x");
      await press_held_z();
      await sleep(PAST_TIMEOUT_MS);
      expect((await value()) === "xz", `the held z did not type in VIM [I]: "${await value()}"`);
      await press_keys("-k", "Escape");
      await wait_label(page_id, "VIM [N]");
      await press_keys(".");
      await wait_value("xxzz");
    });
  }

  await setup("turn timeout off", async () => {
    const dir = config_copy();
    const settings = join(dir, "settings.toml");
    writeFileSync(settings, `timeout = false\n${readFileSync(settings, "utf8")}`);
    // The reload types ,r, which a field in insert or vim mode would take as text or a motion.
    await open_page("page", "ips_reload", { new_tab: true });
    await wait_takes_keys("ips_reload");
    await load_config_dir(dir);
  });

  await run_case("with timeout off a held z waits for the next key, then still matches or types", async () => {
    await open();
    await press_held_z();
    await sleep(PAST_TIMEOUT_MS);
    expect((await value()) === "", "z typed with timeout off");
    const mark = events.length;
    await press_keys("q");
    await wait_match_panel(mark);
    expect((await value()) === "", "zq typed text with timeout off");
    await press_held_z();
    await press_keys("a");
    await wait_value("za");
  });
}
