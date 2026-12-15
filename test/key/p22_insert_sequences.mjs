// A half-typed insert mode sequence, with the test config's `[insert] zq`. The keys it holds type as text when the next key breaks it or when `timeoutlen` (1000 ms by default) passes, as in vim.
// A focus move, a blur and a mode change drop them. VIM [I] and the email field of vim_virtual type them too.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALT } from "./harness.mjs";

export const areas = ["keys", "vim"];

export async function run_cases({ config_copy, load_config_dir, setup, run_case, open_page, press_keys, in_active_tab, wait_takes_keys, poll_until, events, expect, sleep }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const FIELDS = { text: `<input id="box">`, email: `<input id="box" type="email">` };
  const state = async () => JSON.parse(await in_active_tab(`JSON.stringify({ value: document.getElementById("box").value, two: document.getElementById("two").value, active: document.activeElement?.id ?? "" })`));
  const value = async () => (await state()).value;
  // Well past the 1000 ms default, so a held key that would time out has done it.
  const PAST_TIMEOUT_MS = 1500;
  let count = 0;
  const open = async (kind = "text", vim = false) => {
    const page_id = `ips${count++}`;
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

  for (const kind of ["text", "email"]) {
    await run_case(`${kind}: a key that breaks the sequence types the held z before it, so x z a gives xza`, async () => {
      await open(kind);
      await press_keys("x", "z", "a");
      await wait_value("xza");
    });
  }

  await run_case("a lone held z waits, then types once timeoutlen passes", async () => {
    await open();
    await press_keys("x", "z");
    await wait_value("x");
    await sleep(300);
    expect((await value()) === "x", "z typed before the timeout");
    await sleep(PAST_TIMEOUT_MS);
    expect((await value()) === "xz", `the held z did not type after the timeout: "${await value()}"`);
  });

  await run_case("z then q within the timeout matches and types nothing", async () => {
    await open();
    await press_keys("z");
    await sleep(300);
    await press_keys("q");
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
    await press_keys("z");
    await in_active_tab(`document.getElementById("two").focus(); 0`);
    await sleep(PAST_TIMEOUT_MS);
    const after = await state();
    expect(after.value === "" && after.two === "" && after.active === "two", `the held z typed after the focus move: ${JSON.stringify(after)}`);
  });

  await run_case("a blur while the timeout runs drops the held z and leaves insert mode", async () => {
    const page_id = await open();
    await press_keys("z");
    await in_active_tab(`document.activeElement.blur(); 0`);
    await wait_label(page_id, "NORMAL");
    await sleep(PAST_TIMEOUT_MS);
    const after = await state();
    expect(after.value === "" && after.two === "", `the held z typed after the blur: ${JSON.stringify(after)}`);
  });

  for (const kind of ["text", "email"]) {
    await run_case(`VIM [I] in ${kind}: the held z times out into the text, and . repeats it`, async () => {
      const page_id = await open(kind, true);
      await press_keys("x", "z");
      await wait_value("x");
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
    await press_keys("z");
    await sleep(PAST_TIMEOUT_MS);
    expect((await value()) === "", "z typed with timeout off");
    await press_keys("q", "z", "a");
    await wait_value("za");
  });
}
