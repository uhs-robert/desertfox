// Vim mode in email and number inputs, which have no caret API: the `vim_virtual` bundle keeps the caret, lands each edit as a value write and fires one `change` when the focus leaves. Real key presses, with Alt+N or Escape (the setting on for the vvon_ pages) as the entry.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { ALT } from "./harness.mjs";
import { evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["keys", "vim"];

export async function run_cases({ config_copy, load_config_dir, setup, run_case, open_page, press_keys, in_active_tab, wait_event, wait_takes_keys, poll_until, barrier, events, expect, sleep, take_shot, rdp }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const value_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)})?.value ?? null`);
  const wait_value = (id, expected) => poll_until(`${id} to hold ${JSON.stringify(expected)}`, async () => (await value_of(id)) === expected);
  const focused_id = () => in_active_tab(`document.activeElement?.id ?? ""`);
  const escape = () => press_keys("-k", "Escape");
  const focus_box = () => in_active_tab(`document.getElementById("box").focus(); 0`);
  // The label draws before the bundles are in, and keys pressed during the load replay as one batch. Only the bundle reports a visual part, so this proves the session is ready before a case sends a command of several keys.
  const session_ready = async (page_id) => {
    await press_keys("v");
    await wait_label(page_id, "VIM [V]");
    await escape();
    await wait_label(page_id, "VIM [N]");
  };
  const of_page = (mark, page_id, type) => events.slice(mark).filter((event) => event.type === type && event.page_id === page_id);
  // The page reports its `input` events by an async fetch, so a value in the field can come before its report. A check of the reported events waits for the last one.
  const wait_input_report = (mark, page_id, value) => wait_event(mark, (event) => event.type === "page_input" && event.page_id === page_id && event.value === value, `${page_id} to report the input of ${JSON.stringify(value)}`);
  const toast_after = (mark, page_id, what) => wait_event(mark, (event) => event.type === "toast" && event.page_id === page_id, what);

  // The page's own listeners, in the page's world: each `beforeinput`, `input` and `change` it sees goes to the report, and a `data-cancel` on the body makes it cancel every `beforeinput`.
  const page_script = () =>
    in_active_tab(`(() => {
      const script = document.createElement("script");
      script.textContent = ${JSON.stringify(`
        for (const type of ["beforeinput", "input"]) addEventListener(type, (event) => {
          send("page_" + type, { input_type: event.inputType, data: event.data, trusted: event.isTrusted, value: event.target.value });
          if (type === "beforeinput" && document.body.dataset.cancel) event.preventDefault();
        });
        addEventListener("change", (event) => send("page_change", { value: event.target.value, trusted: event.isTrusted }));
      `)};
      document.head.append(script);
      return 0;
    })()`);

  // A page with one field of the given type that holds `text`, typed for real. Ends in insert mode in the field.
  const page_with = async (page_id, type, text, { attributes = "" } = {}) => {
    await open_page("field", page_id, { new_tab: true });
    await wait_label(page_id, page_id.startsWith("vvon_") ? "VIM [I]" : "INSERT");
    await wait_takes_keys(page_id);
    await page_script();
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", '<input id="box" type="${type}" ${attributes}>'); document.getElementById("box").focus(); 0`);
    await wait_label(page_id, page_id.startsWith("vvon_") ? "VIM [I]" : "INSERT");
    if (text) {
      await press_keys(...text);
      await wait_value("box", text);
    }
  };

  await setup("load a config with vim_on_escape on for the vvon_ pages", async () => {
    const dir = config_copy();
    appendFileSync(join(dir, "settings.toml"), '\n[[site_rules]]\nsite = "*://127.0.0.1/*?id=vvon_*"\nvim_on_escape = true\n');
    await load_config_dir(dir);
  });

  await run_case("email: Escape enters vim mode, 0dw, x and u edit at the kept caret, i types mid-text, and the page sees each edit", async () => {
    await page_with("vvon_email", "email", "john.doe@example.com");
    const mark = events.length;
    await escape();
    await wait_label("vvon_email", "VIM [N]");
    await session_ready("vvon_email");
    await press_keys("0", "d", "w");
    await wait_value("box", ".doe@example.com");
    await press_keys("x");
    await wait_value("box", "doe@example.com");
    await press_keys("u");
    await wait_value("box", ".doe@example.com");
    await press_keys("$", "i");
    await wait_label("vvon_email", "VIM [I]");
    await press_keys("Z");
    await wait_value("box", ".doe@example.coZm");
    await escape();
    await wait_label("vvon_email", "VIM [N]");
    const last_mark = events.length;
    await press_keys("x");
    await wait_value("box", ".doe@example.com");
    await wait_input_report(last_mark, "vvon_email", ".doe@example.com");
    expect((await in_active_tab(`document.getElementById("box").getAttribute("type")`)) === "email", "the type attribute changed");
    const inputs = of_page(mark, "vvon_email", "page_input");
    const kinds = inputs.map((event) => `${event.input_type}:${event.value}`);
    expect(JSON.stringify(kinds) === JSON.stringify(["deleteContentBackward:.doe@example.com", "deleteContentBackward:doe@example.com", "historyUndo:.doe@example.com", "insertText:.doe@example.coZm", "deleteContentBackward:.doe@example.com"]), `the page saw ${JSON.stringify(kinds)}`);
    expect(inputs.every((event) => event.trusted === false), "an input event was trusted");
    expect(of_page(mark, "vvon_email", "page_beforeinput").filter((event) => event.trusted).length === 0, "the page saw the typed beforeinput that vim mode cancelled");
    expect(of_page(mark, "vvon_email", "page_change").length === 0, "a change fired before the session ended");
    await escape();
    await wait_label("vvon_email", "NORMAL");
    expect((await focused_id()) !== "box", "the second Escape kept the focus");
    await poll_until("one change event", async () => of_page(mark, "vvon_email", "page_change").length === 1);
    await barrier("vvon_email");
    const changes = of_page(mark, "vvon_email", "page_change");
    expect(changes.length === 1 && changes[0].value === ".doe@example.com", `changes ${JSON.stringify(changes)}`);
  });

  await run_case("number: x on a digit and on the minus sign edits, an edit that leaves no number refuses, and partial text refuses entry", async () => {
    await page_with("vv_number", "number", "1234");
    await press_keys(...ALT("n"));
    await wait_label("vv_number", "VIM [N]");
    await session_ready("vv_number");
    await press_keys("0", "x");
    await wait_value("box", "234");
    await in_active_tab(`document.getElementById("box").value = "-5"; 0`);
    await press_keys("0", "x");
    await wait_value("box", "5");
    await in_active_tab(`document.getElementById("box").value = "5.5"; 0`);
    const mark = events.length;
    await press_keys("$", "x");
    await toast_after(mark, "vv_number", "the toast of the refused edit");
    expect((await value_of("box")) === "5.5", `the value is ${await value_of("box")}`);
    expect(of_page(mark, "vv_number", "page_input").length === 0, "the page saw an input event for the refused edit");
    expect(label_of("vv_number") === "VIM [N]", `badge ${label_of("vv_number")}`);
  });

  await run_case("number: text that is no number yet (1e) refuses entry with a toast", async () => {
    await page_with("vv_partial", "number", "");
    await press_keys("1", "e");
    await poll_until("the partial number", async () => await in_active_tab(`document.getElementById("box").validity.badInput`));
    const entry = events.length;
    await press_keys(...ALT("n"));
    await toast_after(entry, "vv_partial", "the toast of the refused entry");
    expect(label_of("vv_partial") === "INSERT", `badge ${label_of("vv_partial")}`);
  });

  await run_case("keys pressed together with the entry wait for both bundles, none is lost and none types", async () => {
    await page_with("vv_race", "email", "abc@d.e");
    await press_keys(...ALT("n"), "0", "x", "x", "Z");
    await wait_value("box", "c@d.e");
    await sleep(200);
    expect((await value_of("box")) === "c@d.e", `a key typed: ${await value_of("box")}`);
    expect(label_of("vv_race") === "VIM [N]", `label ${label_of("vv_race")}`);
  });

  await run_case("setting on: Escape and keys at once in a field focused a moment before wait for the bundle", async () => {
    await page_with("vvon_race", "number", "987");
    await in_active_tab(`document.getElementById("box").blur(); document.body.insertAdjacentHTML("beforeend", '<input id="late" type="number" value="456">'); document.getElementById("late").focus(); 0`);
    await press_keys("-k", "Escape", "0", "x");
    await wait_value("late", "56");
    expect(label_of("vvon_race") === "VIM [N]", `label ${label_of("vvon_race")}`);
  });

  await run_case("the field removed or blurred right after the entry ends the mode, and the next key is a normal key", async () => {
    await page_with("vv_gone", "email", "a@b.c");
    await press_keys(...ALT("n"));
    await in_active_tab(`document.getElementById("box").remove(); 0`);
    await press_keys("v");
    await wait_label("vv_gone", "CARET");
    await escape();
    await wait_label("vv_gone", "NORMAL");
    await page_with("vv_blur", "email", "a@b.c");
    await press_keys(...ALT("n"));
    await in_active_tab(`document.getElementById("box").blur(); 0`);
    await wait_label("vv_blur", "NORMAL");
    await focus_box();
    await wait_label("vv_blur", "INSERT");
    await press_keys("q");
    await wait_value("box", "a@b.cq");
  });

  await run_case("a page that cancels beforeinput keeps its value, and the mode stays with a toast", async () => {
    await page_with("vv_cancel", "email", "a@b.c");
    await in_active_tab(`document.body.dataset.cancel = "1"; 0`);
    await press_keys(...ALT("n"));
    await wait_label("vv_cancel", "VIM [N]");
    await session_ready("vv_cancel");
    const mark = events.length;
    await press_keys("0", "x");
    await toast_after(mark, "vv_cancel", "the toast of the cancelled edit");
    expect((await value_of("box")) === "a@b.c", `the value is ${await value_of("box")}`);
    expect(label_of("vv_cancel") === "VIM [N]", `badge ${label_of("vv_cancel")}`);
  });

  await run_case("email sanitizing would change the edit, so it lands nothing: a leading space by r and by typing", async () => {
    await page_with("vv_trim", "email", "a@b.c");
    await press_keys(...ALT("n"));
    await wait_label("vv_trim", "VIM [N]");
    await session_ready("vv_trim");
    let mark = events.length;
    await press_keys("0", "r", "-k", "space");
    await toast_after(mark, "vv_trim", "the toast of the refused r");
    expect((await value_of("box")) === "a@b.c", `the value is ${await value_of("box")}`);
    // A toast still up takes the next message with no new report, so the case waits for it to go.
    await wait_event(mark, (event) => event.type === "toast_gone" && event.page_id === "vv_trim", "the first toast to go", 15000);
    await press_keys("0", "i");
    await wait_label("vv_trim", "VIM [I]");
    mark = events.length;
    await press_keys("-k", "space");
    await toast_after(mark, "vv_trim", "the toast of the refused space");
    await press_keys("x");
    await wait_value("box", "xa@b.c");
    await wait_input_report(mark, "vv_trim", "xa@b.c");
    expect(of_page(mark, "vv_trim", "page_input").map((event) => event.value).join() === "xa@b.c", "the page saw the refused space");
  });

  await run_case("the session ends with one change on blur, and with none for an edit undone", async () => {
    await page_with("vv_session_change", "email", "ab@c.d");
    // Firefox sends its own change on blur after typing, so a fresh focus starts the case.
    await in_active_tab(`document.getElementById("box").blur(); 0`);
    await wait_label("vv_session_change", "NORMAL");
    await focus_box();
    await wait_label("vv_session_change", "INSERT");
    let mark = events.length;
    await wait_takes_keys("vv_session_change");
    await press_keys(...ALT("n"));
    await wait_label("vv_session_change", "VIM [N]");
    await session_ready("vv_session_change");
    await press_keys("0", "x");
    await wait_value("box", "b@c.d");
    await in_active_tab(`document.getElementById("box").blur(); 0`);
    await wait_label("vv_session_change", "NORMAL");
    await poll_until("the change of the blur", async () => of_page(mark, "vv_session_change", "page_change").length === 1);
    expect(of_page(mark, "vv_session_change", "page_change")[0].trusted === false, "the change was trusted, so not the session's own");
    mark = events.length;
    await focus_box();
    await wait_label("vv_session_change", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("vv_session_change", "VIM [N]");
    await press_keys("0", "x");
    await wait_value("box", "@c.d");
    await press_keys("u");
    await wait_value("box", "b@c.d");
    await in_active_tab(`document.getElementById("box").blur(); 0`);
    await wait_label("vv_session_change", "NORMAL");
    await barrier("vv_session_change");
    await sleep(200);
    expect(of_page(mark, "vv_session_change", "page_change").length === 0, "a change fired for an edit that was undone");
  });

  await run_case("typing before the session makes Firefox send its own change on blur, and the session sends none of its own", async () => {
    await page_with("vv_typed", "email", "ab@c.d");
    const mark = events.length;
    await press_keys(...ALT("n"));
    await wait_label("vv_typed", "VIM [N]");
    await session_ready("vv_typed");
    await press_keys("0", "x");
    await wait_value("box", "b@c.d");
    await in_active_tab(`document.getElementById("box").blur(); 0`);
    await wait_label("vv_typed", "NORMAL");
    await barrier("vv_typed");
    await sleep(200);
    const changes = of_page(mark, "vv_typed", "page_change");
    expect(changes.length === 1 && changes[0].trusted === true && changes[0].value === "b@c.d", `changes ${JSON.stringify(changes)}`);
  });

  // Firefox sends its own change when a page that the user typed in navigates away, so a session's edits send one too.
  await run_case("a navigation during the session sends one change", async () => {
    await page_with("vv_leave", "email", "ab@c.d");
    await in_active_tab(`document.getElementById("box").blur(); 0`);
    await wait_label("vv_leave", "NORMAL");
    await focus_box();
    await wait_label("vv_leave", "INSERT");
    const mark = events.length;
    await press_keys(...ALT("n"));
    await wait_label("vv_leave", "VIM [N]");
    await session_ready("vv_leave");
    await press_keys("0", "x");
    await wait_value("box", "b@c.d");
    await open_page("page", "vv_left", {});
    await sleep(300);
    const changes = of_page(mark, "vv_leave", "page_change");
    expect(changes.length === 1 && changes[0].value === "b@c.d", `changes ${JSON.stringify(changes)}`);
  });

  // A real mouse press, so the browser puts its own caret where the user clicked.
  const click_at = async (x, y) => {
    await evaluate_in_chrome(rdp, `(async () => {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const browser = win.gBrowser.selectedBrowser;
      const box = browser.getBoundingClientRect();
      const at = [(win.mozInnerScreenX + box.left + ${x}) * win.devicePixelRatio, (win.mozInnerScreenY + box.top + ${y}) * win.devicePixelRatio];
      for (const message of [win.windowUtils.NATIVE_MOUSE_MESSAGE_MOVE, win.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_DOWN, win.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_UP]) {
        win.windowUtils.sendNativeMouseEvent(at[0], at[1], message, 0, 0, browser, null);
        await new Promise((resolve) => win.setTimeout(resolve, 20));
      }
    })()`);
  };

  await run_case("setting on: with both bundles in, a click into another email field types in plain insert where the browser put its caret", async () => {
    await page_with("vvon_click", "email", "ab@c.d");
    await escape();
    await wait_label("vvon_click", "VIM [N]");
    await session_ready("vvon_click");
    await escape();
    await wait_label("vvon_click", "NORMAL");
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", '<p><input id="other" type="email" value="mm@n.o" style="font: 20px monospace; width: 300px"></p>'); 0`);
    const [x, y] = await in_active_tab(`(() => { const box = document.getElementById("other").getBoundingClientRect(); return [box.left + 4, box.top + box.height / 2]; })()`);
    await click_at(x, y);
    await poll_until("the click to focus the field", async () => (await focused_id()) === "other");
    await wait_takes_keys("vvon_click");
    const mark = events.length;
    await press_keys("Z");
    await wait_value("other", "Zmm@n.o");
    await wait_input_report(mark, "vvon_click", "Zmm@n.o");
    const typed = of_page(mark, "vvon_click", "page_input");
    expect(typed.length === 1 && typed[0].trusted === true, `the page saw ${JSON.stringify(typed)}`);
  });

  await run_case("number: an insert of the session types -3.5 in order into an empty field", async () => {
    await page_with("vv_negative", "number", "");
    await press_keys(...ALT("n"));
    await wait_label("vv_negative", "VIM [N]");
    await session_ready("vv_negative");
    await press_keys("i");
    await wait_label("vv_negative", "VIM [I]");
    await press_keys("-k", "minus", "3", ".", "5");
    await wait_value("box", "-3.5");
    await escape();
    await wait_label("vv_negative", "VIM [N]");
    await press_keys("0", "x");
    await wait_value("box", "3.5");
  });

  await run_case("number: u takes back the insert that typed -3.5", async () => {
    await page_with("vv_negative_undo", "number", "");
    await press_keys(...ALT("n"));
    await wait_label("vv_negative_undo", "VIM [N]");
    await session_ready("vv_negative_undo");
    await press_keys("i");
    await wait_label("vv_negative_undo", "VIM [I]");
    await press_keys("-k", "minus", "3", ".", "5");
    await wait_value("box", "-3.5");
    await escape();
    await wait_label("vv_negative_undo", "VIM [N]");
    await press_keys("u");
    await wait_value("box", "");
  });

  await run_case("a number field in an open shadow root: vim edits and an insert at the start land in the field", async () => {
    await open_page("field", "vv_shadow", { new_tab: true });
    await wait_label("vv_shadow", "INSERT");
    await wait_takes_keys("vv_shadow");
    const inner_value = () => in_active_tab(`document.getElementById("shadow_host").shadowRoot.getElementById("inner").value`);
    await in_active_tab(`(() => { const host = document.createElement("div"); host.id = "shadow_host"; document.body.append(host); host.attachShadow({ mode: "open" }).innerHTML = '<input id="inner" type="number" value="1234">'; host.shadowRoot.getElementById("inner").focus(); return 0; })()`);
    await wait_label("vv_shadow", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("vv_shadow", "VIM [N]");
    await session_ready("vv_shadow");
    await press_keys("0", "x");
    await poll_until("the x in the shadow field", async () => (await inner_value()) === "234");
    await press_keys("I");
    await wait_label("vv_shadow", "VIM [I]");
    await press_keys("9");
    await poll_until("the 9 at the start", async () => (await inner_value()) === "9234");
  });

  // The page's pixels in a box of its viewport, as Firefox paints them with the top layer: [r, g, b, a] per pixel, row by row.
  const painted = (box) =>
    evaluate_in_chrome(rdp, `(async () => {
      const window = Services.wm.getMostRecentWindow("navigator:browser");
      const bitmap = await window.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.drawSnapshot(new window.DOMRect(${box.x}, ${box.y}, ${box.width}, ${box.height}), 1, "white");
      const canvas = window.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = ${box.width};
      canvas.height = ${box.height};
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return Array.from(context.getImageData(0, 0, ${box.width}, ${box.height}).data);
    })()`);
  const pixels_of = (data) => Array.from({ length: data.length / 4 }, (_, index) => data.slice(index * 4, index * 4 + 3));
  // The block of vim mode: the field's red text color at 0.4 opacity over the white field.
  const is_block_pink = ([r, g, b]) => r > 230 && Math.abs(g - 153) < 30 && Math.abs(b - 153) < 30;

  // Waits until the left half of the first character, a band across the middle of the line, shows the block (or shows none). The field's own red text paints a few of the same pixels, so "none" allows under a fifth of the band.
  const block_on_first_character = (field, shown) =>
    poll_until(shown ? "the block on the first character" : "no block on the first character", async () => {
      const cell = pixels_of(await painted({ x: field.x + 1, y: field.y + field.height / 2 - 5, width: 5, height: 10 }));
      const pink = cell.filter(is_block_pink).length;
      return shown ? pink >= cell.length * 0.4 : pink < cell.length * 0.2;
    });

  await run_case("an email field in a modal dialog shows the drawn block above the dialog, and a page rule on ::backdrop dims nothing more", async () => {
    await page_with("vv_dialog", "email", "");
    await in_active_tab(`(() => {
      document.getElementById("box").remove();
      const style = document.createElement("style");
      style.textContent = "::backdrop { background: rgb(0 0 0 / 0.5); } dialog { padding: 20px; border: 0; background: white; } #box { font: 20px monospace; color: rgb(255, 0, 0); background: white; border: 0; padding: 0; width: 300px; height: 30px; outline: none; }";
      document.head.append(style);
      document.body.insertAdjacentHTML("beforeend", '<dialog id="dialog"><input id="box" type="email"></dialog>');
      document.getElementById("dialog").showModal();
      document.getElementById("box").focus();
      return 0;
    })()`);
    await press_keys("a", "b", "@", "c", "d");
    await wait_value("box", "ab@cd");
    await press_keys(...ALT("n"));
    await wait_label("vv_dialog", "VIM [N]");
    await press_keys("0");
    const field = await in_active_tab(`(() => { const box = document.getElementById("box").getBoundingClientRect(); return { x: Math.round(box.left), y: Math.round(box.top), height: Math.round(box.height) }; })()`);
    await block_on_first_character(field, true);
    // The dialog's padding, left of the field, stays white: a backdrop of the caret's host would dim it with the page's rule.
    const [padding] = pixels_of(await painted({ x: field.x - 10, y: field.y + 5, width: 1, height: 1 }));
    expect(padding.every((channel) => channel > 240), `the dialog's padding is ${padding}`);
  });

  // Outside a dialog a closed host paints in the page, so this is where a block left behind after blur shows.
  await run_case("an email field outside a dialog shows no drawn block once it loses the focus", async () => {
    await page_with("vv_blur", "email", "");
    await in_active_tab(`(() => {
      const box = document.getElementById("box");
      box.style.cssText = "font: 20px monospace; color: rgb(255, 0, 0); background: white; border: 0; padding: 0; width: 300px; height: 30px; outline: none";
      box.focus();
      return 0;
    })()`);
    await press_keys("a", "b", "@", "c", "d");
    await wait_value("box", "ab@cd");
    await press_keys(...ALT("n"));
    await wait_label("vv_blur", "VIM [N]");
    await press_keys("0");
    const field = await in_active_tab(`(() => { const box = document.getElementById("box").getBoundingClientRect(); return { x: Math.round(box.left), y: Math.round(box.top), height: Math.round(box.height) }; })()`);
    await block_on_first_character(field, true);
    await in_active_tab(`(() => { document.getElementById("box").blur(); return 0; })()`);
    await block_on_first_character(field, false);
  });

  await run_case("in a frame with no mode badge, an email field in a modal dialog shows the drawn block above the dialog, and a page rule on ::backdrop dims nothing more", async () => {
    await page_with("vv_dialog_frame", "email", "");
    await in_active_tab(`(() => {
      document.getElementById("box").remove();
      const frame = document.createElement("iframe");
      frame.id = "frame";
      frame.style.cssText = "width: 600px; height: 300px; border: 0";
      document.body.prepend(frame);
      const doc = frame.contentDocument;
      const style = doc.createElement("style");
      style.textContent = "::backdrop { background: rgb(0 0 0 / 0.5); } dialog { padding: 20px; border: 0; background: white; } #box { font: 20px monospace; color: rgb(255, 0, 0); background: white; border: 0; padding: 0; width: 300px; height: 30px; outline: none; }";
      doc.head.append(style);
      doc.body.insertAdjacentHTML("beforeend", '<dialog id="dialog"><input id="box" type="email"></dialog>');
      doc.getElementById("dialog").showModal();
      doc.getElementById("box").focus();
      return 0;
    })()`);
    await press_keys("a", "b", "@", "c", "d");
    await poll_until("the frame's field to hold ab@cd", async () => (await in_active_tab(`document.getElementById("frame").contentDocument.getElementById("box").value`)) === "ab@cd");
    // The frame's content script sets this attribute when it starts, and Alt+N sent before that reaches no one.
    await poll_until("the frame's content script to start", async () => await in_active_tab(`document.getElementById("frame").contentDocument.documentElement.hasAttribute("data-desertfox-tree-read-ms")`));
    await press_keys(...ALT("n"));
    await wait_label("vv_dialog_frame", "VIM [N]");
    const field = await in_active_tab(`(() => { const frame = document.getElementById("frame").getBoundingClientRect(); const inner = document.getElementById("frame").contentDocument.getElementById("box").getBoundingClientRect(); const box = { left: frame.left + inner.left, top: frame.top + inner.top, height: inner.height }; return { x: Math.round(box.left), y: Math.round(box.top), height: Math.round(box.height) }; })()`);
    await press_keys("0");
    await block_on_first_character(field, true);
    // The dialog's padding, left of the field, stays white: a backdrop of the caret's host would dim it with the page's rule.
    const [padding] = pixels_of(await painted({ x: field.x - 10, y: field.y + 5, width: 1, height: 1 }));
    expect(padding.every((channel) => channel > 240), `the dialog's padding is ${padding}`);
  });

  // Set DESERTFOX_SHOT_DIR to save the drawn caret, in a left-aligned field and in a right-aligned number field, for a person to look at.
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  if (shot_dir) {
    await run_case("screenshots of the drawn caret", async () => {
      await page_with("vv_shot", "email", "someone@example.com", { attributes: 'style="font: 20px sans-serif; width: 300px"' });
      await press_keys(...ALT("n"));
      await wait_label("vv_shot", "VIM [N]");
      await press_keys("0", "w");
      await sleep(300);
      await take_shot(`${shot_dir}/email-normal.png`);
      await press_keys("v", "e");
      await wait_label("vv_shot", "VIM [V]");
      await sleep(300);
      await take_shot(`${shot_dir}/email-visual.png`);
      await escape();
      await press_keys("a");
      await wait_label("vv_shot", "VIM [I]");
      await sleep(300);
      await take_shot(`${shot_dir}/email-insert.png`);
      await page_with("vv_shot_number", "number", "12345.75", { attributes: 'style="font: 20px sans-serif; width: 300px; text-align: right"' });
      await press_keys(...ALT("n"));
      await wait_label("vv_shot_number", "VIM [N]");
      await press_keys("0", "l", "l");
      await sleep(300);
      await take_shot(`${shot_dir}/number-right-normal.png`);
      await page_with("vv_shot_long", "email", "a.very.long.address.that.does.not.fit@example.com", { attributes: 'style="font: 20px sans-serif; width: 150px"' });
      await press_keys(...ALT("n"));
      await wait_label("vv_shot_long", "VIM [N]");
      await press_keys("0", "w", "w");
      await sleep(300);
      await take_shot(`${shot_dir}/email-long-start.png`);
    });
  }
}
