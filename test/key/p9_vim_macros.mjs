// Macros of vim mode: q, @ and @@ inside a text box, the commands they record and replay, what a password field keeps out of them, and the ways a recording or a replay ends early.
import { ALT } from "./harness.mjs";

export const areas = ["keys", "bundles", "vim"];

export async function run_cases({ run_case, open_page, press_keys, in_active_tab, in_background, wait_takes_keys, poll_until, events, sleep, settle_focus, expect }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label).catch((error) => { throw new Error(`${error.message}, label ${label_of(page_id)}`); });
  const value_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).value`);
  const wait_value = (id, expected) => poll_until(`${id} to hold ${JSON.stringify(expected)}`, async () => (await value_of(id)) === expected);
  const caret_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).selectionStart`);
  const selected = (id) => in_active_tab(`(() => { const el = document.getElementById(${JSON.stringify(id)}); return el.value.slice(el.selectionStart, el.selectionEnd); })()`);
  // The toast text sits in a closed shadow root, which the extension's own world can read.
  const toast_text = () => in_active_tab(`(() => {
    const host = [...document.documentElement.children].find((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast"));
    return host ? host.openOrClosedShadowRoot.querySelector(".desertfox-toast")?.textContent ?? "" : "";
  })()`);
  const register = (name) => in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: ${JSON.stringify(name)} })`);
  const wait_steps = (name, expected) =>
    poll_until(`register ${name} to hold ${JSON.stringify(expected)}`, async () => JSON.stringify(await register(name)) === JSON.stringify(expected)).catch(async (error) => {
      throw new Error(`${error.message}, it holds ${JSON.stringify(await register(name))}`);
    });
  const vim_keys = (keys) => ({ id: "vim.keys", args: { mode: "vim", keys } });
  const store_macro = (name, steps) => in_background(`browser.storage.local.set({ ${JSON.stringify(`desertfox_register_${name}`)}: ${JSON.stringify(steps)} })`);
  const reset = (id, value) => in_active_tab(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.focus(); el.setSelectionRange(0, 0); return 0; })()`);
  const enter_vim = async (page_id, field) => {
    await in_active_tab(`document.getElementById(${JSON.stringify(field)}).focus(); 0`);
    await wait_label(page_id, "INSERT");
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
  };
  const page_with_fields = async (page_id) => {
    await open_page("page", page_id, { new_tab: true });
    await settle_focus();
    await wait_takes_keys(page_id);
    await in_active_tab(`document.body.insertAdjacentHTML("afterbegin", '<textarea id="ta" rows="4" cols="30"></textarea><input id="pw" type="password"><input id="code" autocomplete="cc-number"><input id="other">'); 0`);
  };
  const vim_on = async (page_id, value, field = "ta") => {
    await page_with_fields(page_id);
    await enter_vim(page_id, field);
    await reset(field, value);
  };

  await run_case("qa in vim mode records and does not type, and @a plays", async () => {
    await vim_on("vm_keys", "one two three four");
    await press_keys("q", "a");
    await wait_label("vm_keys", "VIM [N] recording @a");
    await press_keys("d", "w");
    await wait_value("ta", "two three four");
    await press_keys("q");
    await wait_label("vm_keys", "VIM [N]");
    await wait_steps("a", [vim_keys("d w")]);
    await press_keys("@", "a");
    await wait_value("ta", "three four");
    await press_keys("@", "@");
    await wait_value("ta", "four");
    expect(label_of("vm_keys") === "VIM [N]", `label ${label_of("vm_keys")}`);
  });

  await run_case("a page macro that enters the field deletes the word again, not only the operator", async () => {
    await page_with_fields("vm_page");
    await in_active_tab(`document.getElementById("ta").value = "one two three"; 0`);
    await press_keys("q", "b");
    await wait_label("vm_page", "NORMAL recording @b");
    await press_keys("g", "i");
    await wait_label("vm_page", "INSERT recording @b");
    await press_keys(...ALT("n"));
    await wait_label("vm_page", "VIM [N] recording @b");
    await press_keys("0", "d", "w");
    await wait_value("ta", "two three");
    await press_keys("-k", "Escape");
    await wait_label("vm_page", "NORMAL recording @b");
    await press_keys("q");
    await wait_label("vm_page", "NORMAL");
    await press_keys("@", "b");
    await wait_value("ta", "three");
  });

  // Recording starts on the page, so the case does not depend on q in vim mode.
  await run_case("a password field keeps the characters of f, r and R out of the macro, and a text box records them", async () => {
    const enter = { id: "vim.enter", args: {} };
    const leave = { id: "mode.escape", args: {} };
    for (const [field, reg, expected] of [["pw", "c", [enter, vim_keys("<Secret> <Secret> x <Secret>"), leave]], ["ta", "d", [enter, vim_keys("f Z r Q x R W <Escape>"), leave]]]) {
      const page = `vm_secret_${field}`;
      await page_with_fields(page);
      await in_active_tab(`document.getElementById("${field}").value = "abZdef"; 0`);
      await press_keys("q", reg);
      await wait_label(page, `NORMAL recording @${reg}`);
      await in_active_tab(`document.getElementById("${field}").focus(); 0`);
      await wait_label(page, `INSERT recording @${reg}`);
      await press_keys(...ALT("n"));
      await wait_label(page, `VIM [N] recording @${reg}`);
      await in_active_tab(`document.getElementById("${field}").setSelectionRange(0, 0); 0`);
      await press_keys("f", "Z", "r", "Q");
      await wait_value(field, "abQdef");
      await press_keys("x", "R", "W");
      await wait_value(field, "abWef");
      await press_keys("-k", "Escape");
      await wait_label(page, `VIM [N] recording @${reg}`);
      await press_keys("-k", "Escape");
      await wait_label(page, `NORMAL recording @${reg}`);
      await press_keys("q");
      await wait_label(page, "NORMAL");
      await wait_steps(reg, expected);
    }
    // The macro of the password field stops at its first left-out key, and the x after it never runs.
    await vim_on("vm_secret_play", "abZdef", "pw");
    // Without the recorded `vim.enter`, which refuses in a field that is in vim mode already.
    await store_macro("s", (await register("c")).slice(1));
    await press_keys("@", "s");
    await poll_until("the refusal", async () => (await toast_text()).includes("a character from a secret field was not recorded"));
    await sleep(300);
    expect((await value_of("pw")) === "abZdef", `the replay changed the field: ${await value_of("pw")}`);
  });

  await run_case("q is an argument after f and r and text in insert mode, also while a macro records", async () => {
    await vim_on("vm_args", "abqcd e");
    await press_keys("f", "q");
    await poll_until("the caret on the q", async () => (await caret_of("ta")) === 2);
    await press_keys("0", "r", "q");
    await wait_value("ta", "qbqcd e");
    await press_keys("q", "e");
    await wait_label("vm_args", "VIM [N] recording @e");
    await press_keys("f", " ", "0", "f", "q", "r", "q", "i");
    await wait_label("vm_args", "VIM [I] recording @e");
    await press_keys("@", "q", "@");
    await wait_value("ta", "qb@q@qcd e");
    await press_keys("-k", "Escape");
    await wait_label("vm_args", "VIM [N] recording @e");
    await press_keys("q");
    await wait_label("vm_args", "VIM [N]");
    await wait_steps("e", [vim_keys("f <Space> 0 f q r q i"), { id: "vim.keys", args: { mode: "insert", keys: "@ q @" } }, { id: "mode.escape", args: {} }]);
    await reset("ta", "abqcd e");
    await press_keys("@", "e");
    await wait_value("ta", "ab@q@qcd e");
    await wait_label("vm_args", "VIM [N]");
  });

  await run_case("visual mode records and plays, with a count typed before @", async () => {
    await vim_on("vm_visual", "abcdefghij");
    await press_keys("v");
    await wait_label("vm_visual", "VIM [V]");
    await press_keys("q", "f");
    await wait_label("vm_visual", "VIM [V] recording @f");
    await press_keys("l");
    await poll_until("the selection of two", async () => (await selected("ta")) === "ab");
    await press_keys("q");
    await wait_label("vm_visual", "VIM [V]");
    await wait_steps("f", [vim_keys("l")]);
    await press_keys("3", "@", "f");
    await poll_until("the selection of five", async () => (await selected("ta")) === "abcde");
    await press_keys("d");
    await wait_value("ta", "fghij");
    await wait_label("vm_visual", "VIM [N]");
  });

  await run_case("a macro stops where a command was left out of a secret field", async () => {
    // A secret field that is no password box: Firefox opens a popup of its own while the user types in one, and that takes the first Escape.
    await vim_on("vm_left_out", "abcabc", "code");
    await press_keys("q", "p");
    await wait_label("vm_left_out", "VIM [N] recording @p");
    await press_keys("c", "t", "c");
    await wait_label("vm_left_out", "VIM [I] recording @p");
    await press_keys("Z", "-k", "Escape");
    await wait_label("vm_left_out", "VIM [N] recording @p");
    await press_keys("x", "q");
    await wait_label("vm_left_out", "VIM [N]");
    await wait_steps("p", [vim_keys("<Secret>"), { id: "mode.escape", args: {} }, vim_keys("x")]);
    await reset("code", "abcabc");
    await press_keys("@", "p");
    await poll_until("the refusal", async () => (await toast_text()).includes("a character from a secret field was not recorded"));
    await sleep(300);
    expect((await value_of("code")) === "abcabc" && label_of("vm_left_out") === "VIM [N]", `value ${await value_of("code")}, label ${label_of("vm_left_out")}`);
  });

  await run_case("a motion that fails ends every pass and the macro around it, with no toast then or in live typing", async () => {
    await vim_on("vm_fail", "abc\ndef\nghi");
    await store_macro("g", [vim_keys("x j")]);
    await store_macro("h", [{ id: "macro.play", args: { reg: "g", count: 9 } }, vim_keys("d d")]);
    await press_keys("@", "h");
    await wait_value("ta", "bc\nef\nhi");
    await press_keys("j", "f", "Z");
    await sleep(500);
    expect((await value_of("ta")) === "bc\nef\nhi", `a step ran after the failure: ${await value_of("ta")}`);
    expect((await toast_text()) === "", `a toast shows: ${await toast_text()}`);
    // The keys after the failure run at once.
    await press_keys("x");
    await wait_value("ta", "bc\nef\ni");
  });

  await run_case("a field macro played from the page says what it needs", async () => {
    await page_with_fields("vm_no_field");
    await store_macro("i", [vim_keys("d w")]);
    await press_keys("@", "i");
    await poll_until("the refusal", async () => (await toast_text()).includes("Macro needs Vim editing in a field"));
  });

  await run_case("keys pressed with no pause all reach the macro in order, a put that waits for its register too", async () => {
    await vim_on("vm_fast", "one two three four");
    await press_keys("q", "j");
    await wait_label("vm_fast", "VIM [N] recording @j");
    await press_keys("d", "w", "w", "P", "x", "2", "l", '"', "k", "y", "l", "q");
    await wait_label("vm_fast", "VIM [N]");
    await wait_steps("j", [vim_keys('d w w P x 2 l " k y l')]);
    // The keys after q a wait until the recording is on.
    await press_keys("q", "k", "0", "x");
    await wait_label("vm_fast", "VIM [N] recording @k");
    await press_keys("q");
    await wait_label("vm_fast", "VIM [N]");
    await wait_steps("k", [vim_keys("0 x")]);
  });

  await run_case("a macro saved by an older version runs as before", async () => {
    await vim_on("vm_old", "one two");
    await store_macro("l", [{ id: "vim.move", args: { unit: "word", direction: "forward", big: false, count: 0 } }, { id: "vim.edit", args: { edit: "delete_char", register: "", count: 2 } }]);
    await press_keys("@", "l");
    await wait_value("ta", "one o");
  });

  await run_case("a replay stops where its edit takes the focus out of the field or loads another page", async () => {
    await vim_on("vm_focus", "abcdef");
    await store_macro("m", [vim_keys("x x x"), vim_keys("x")]);
    await in_active_tab(`document.getElementById("ta").addEventListener("input", () => document.getElementById("other").focus(), { once: true }); document.getElementById("other").value = "zzzz"; 0`);
    await press_keys("@", "m");
    await poll_until("the refusal", async () => (await toast_text()).includes("Macro needs Vim editing in a field"));
    expect((await value_of("ta")) === "bcdef" && (await value_of("other")) === "zzzz", `${await value_of("ta")} and ${await value_of("other")}`);

    await vim_on("vm_leave", "abcdef");
    await in_active_tab(`document.getElementById("ta").addEventListener("input", () => { location.search = "?id=vm_landed"; }, { once: true }); 0`);
    await press_keys("@", "m");
    await poll_until("the new page to refuse the next step", async () => (await in_active_tab("location.search")) === "?id=vm_landed" && (await toast_text()).includes("Macro"));
  });

  await run_case("a recording goes on over a lost focus and another page, and keeps only whole commands", async () => {
    await vim_on("vm_lost", "one two");
    await press_keys("q", "n");
    await wait_label("vm_lost", "VIM [N] recording @n");
    await press_keys("x", "d");
    await wait_value("ta", "ne two");
    await in_active_tab(`document.activeElement.blur(); 0`);
    await wait_label("vm_lost", "NORMAL recording @n");
    await in_active_tab(`location.search = "?id=vm_next"; 0`);
    await wait_label("vm_next", "NORMAL recording @n");
    await wait_takes_keys("vm_next");
    await press_keys("q");
    await wait_label("vm_next", "NORMAL");
    await wait_steps("n", [vim_keys("x")]);
  });

  await run_case("a macro that enters a rich text area and an email box runs its keys once their bundle is in", async () => {
    const enter_first = [{ id: "page.focus_input", args: {} }, { id: "vim.enter", args: {} }, vim_keys("0 d w")];
    await store_macro("o", enter_first);
    for (const [page, html] of [["vm_rich", '<div id="box" contenteditable="true">one two</div>'], ["vm_email", '<input id="box" type="email" value="one two">']]) {
      await open_page("page", page, { new_tab: true });
      await settle_focus();
      await wait_takes_keys(page);
      await in_active_tab(`document.body.innerHTML = ${JSON.stringify(html)}; 0`);
      await press_keys("@", "o");
      await poll_until(`the first word gone on ${page}`, async () => (await in_active_tab(`(() => { const box = document.getElementById("box"); return (box.value ?? box.textContent).trim(); })()`)) === "two").catch(async (error) => { throw new Error(`${error.message}, label ${label_of(page)}, toast ${await toast_text()}, focus ${await in_active_tab("document.activeElement.id")}, html ${await in_active_tab("document.body.innerHTML")}`); });
    }
  });

  // Vim mode holds the keys behind the record and stop keys until the field has the new keymap, so none is read with the old one.
  await run_case("q in one burst with the start of a vim recording stops it, and a start in one burst with the stop starts", async () => {
    await vim_on("vm_burst", "abcdefgh");
    for (const reg of ["g", "h", "i", "j"]) {
      await reset("ta", "abcdefgh");
      await press_keys(`q${reg}0xq`);
      await wait_steps(reg, [vim_keys("0 x")]);
      await wait_label("vm_burst", "VIM [N]");
      await wait_value("ta", "bcdefgh");
    }
    await press_keys("q", "k");
    await wait_label("vm_burst", "VIM [N] recording @k");
    await press_keys("qql");
    await wait_label("vm_burst", "VIM [N] recording @l");
    await press_keys("q");
    await wait_label("vm_burst", "VIM [N]");
  });

  // The page has the new keymap before the command replies, and a key held into an insert loses its caret move or delete. The reply is kept shut from here until the keys have arrived, which has to be inside the 1 s after which the command answers anyway.
  await run_case("insert keys typed right after the recording badge keep their caret moves and deletes", async () => {
    await vim_on("vm_late", "word");
    await in_background(`(() => { const send = browser.tabs.sendMessage; const gate = { send }; gate.shut = new Promise((resolve) => (gate.open = resolve)); globalThis.reply_gate = gate; browser.tabs.sendMessage = async (tab_id, message, ...rest) => { if (message.await_install) gate.asked_at ??= Date.now(); const answer = await send.call(browser.tabs, tab_id, message, ...rest); if (message.await_install) await gate.shut; return answer; }; return 0; })()`);
    try {
      await press_keys("q", "m");
      await wait_label("vm_late", "VIM [N] recording @m");
      await press_keys("A", "x", "-k", "Left", "y", "z", "-k", "BackSpace", "-k", "Escape");
      await wait_value("ta", "wordyx");
      const waited_ms = await in_background(`Date.now() - globalThis.reply_gate.asked_at`);
      expect(waited_ms < 1000, `the keys arrived ${waited_ms} ms after the command began its wait, so it may have replied first`);
      await in_background(`(() => { globalThis.reply_gate.open(); return 0; })()`);
      await wait_label("vm_late", "VIM [N] recording @m");
      await press_keys("q");
      await wait_label("vm_late", "VIM [N]");
    } finally {
      await in_background(`(() => { globalThis.reply_gate.open(); browser.tabs.sendMessage = globalThis.reply_gate.send; return 0; })()`);
    }
  });
}
