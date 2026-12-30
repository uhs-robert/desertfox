// Vim mode visual selections and the repeat: v and V with motions and operators, the native selection, `.` with its count and typed text, a mouse selection, a password box and the end of the session. Real key presses in a textarea, with Alt+N as the entry.
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["keys", "bundles"];

export async function run_cases({ open_page, press_keys, in_active_tab, wait_takes_keys, poll_until, events, expect, sleep, run_case }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const value_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)})?.value ?? null`);
  const selection_of = (id) => in_active_tab(`((el) => el.selectionStart + "-" + el.selectionEnd)(document.getElementById(${JSON.stringify(id)}))`);
  const wait_value = (id, expected) => poll_until(`${id} to hold ${JSON.stringify(expected)}`, async () => (await value_of(id)) === expected);
  const add_fields = (html) => in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)}); 0`);
  const focus_on = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).focus(); 0`);
  const escape = () => press_keys("-k", "Escape");

  // A textarea that holds `text`, typed in insert mode so the page's undo stack has the typing. Ends in vim mode.
  const vim_with = async (id, text, field = '<textarea id="ta" rows="4" cols="30"></textarea>') => {
    await open_page("field", id, { new_tab: true });
    await wait_label(id, "INSERT");
    await wait_takes_keys(id);
    await add_fields(field);
    await focus_on("ta");
    await wait_label(id, "INSERT");
    await press_keys(...text);
    await wait_value("ta", text);
    await press_keys(...ALT("n"));
    await wait_label(id, "VIM [N]");
    // The label draws before the bundle is in, and keys pressed during the load are replayed as one batch, so a key that needs an earlier one to have run can be lost. Only the bundle reports a visual part.
    await press_keys("v");
    await wait_label(id, "VIM [V]");
    await escape();
    await wait_label(id, "VIM [N]");
  };

  await run_case("v and V show their parts, the native selection follows the motions, and Escape or the same key leaves", async () => {
    await vim_with("vv_parts", "one two three");
    await press_keys("0", "v");
    await wait_label("vv_parts", "VIM [V]");
    await press_keys("e");
    await poll_until("the selection of the word", async () => (await selection_of("ta")) === "0-3");
    await press_keys("o", "w");
    await poll_until("the selection from the second word start back", async () => (await selection_of("ta")) === "2-5");
    await escape();
    await wait_label("vv_parts", "VIM [N]");
    await poll_until("a collapsed caret", async () => /^(\d+)-\1$/.test(await selection_of("ta")));
    await press_keys("V");
    await wait_label("vv_parts", "VIM [VL]");
    await press_keys("V");
    await wait_label("vv_parts", "VIM [N]");
    await press_keys("v");
    await wait_label("vv_parts", "VIM [V]");
    await press_keys("v");
    await wait_label("vv_parts", "VIM [N]");
  });

  await run_case("d, c, y, p, x and ~ act on the selection as one net edit, so one page undo restores it", async () => {
    await vim_with("vv_ops", "one two three");
    await press_keys("0", "v", "e", "d");
    await wait_value("ta", " two three");
    await wait_label("vv_ops", "VIM [N]");
    await press_keys(...CTRL("z"));
    await wait_value("ta", "one two three");
    await press_keys("0", "v", "e", "~");
    await wait_value("ta", "ONE two three");
    await press_keys("w", "v", "e", "y", "$", "p");
    await wait_value("ta", "ONE two threetwo");
    await press_keys("0", "v", "w", "c");
    await wait_label("vv_ops", "VIM [I]");
    await press_keys("X", "Y");
    await wait_value("ta", "XYwo threetwo");
    await escape();
    await wait_label("vv_ops", "VIM [N]");
    await press_keys("V", "x");
    await wait_value("ta", "");
  });

  await run_case("visual U and u change the case of the selection and V does it for whole rows", async () => {
    await vim_with("vv_case", "one two\nthree");
    await press_keys("g", "g", "0", "v");
    await wait_label("vv_case", "VIM [V]");
    await press_keys("e");
    await poll_until("the selection of the word", async () => (await selection_of("ta")) === "0-3");
    await press_keys("U");
    await wait_label("vv_case", "VIM [N]");
    await wait_value("ta", "ONE two\nthree");
    await press_keys("g", "g", "V");
    await wait_label("vv_case", "VIM [VL]");
    await press_keys("j");
    await poll_until("the selection of both rows", async () => (await selection_of("ta")) === "0-13");
    await press_keys("U");
    await wait_label("vv_case", "VIM [N]");
    await wait_value("ta", "ONE TWO\nTHREE");
    await press_keys("g", "g", "V");
    await wait_label("vv_case", "VIM [VL]");
    await press_keys("j");
    await poll_until("the selection of both rows again", async () => (await selection_of("ta")) === "0-13");
    await press_keys("u");
    await wait_label("vv_case", "VIM [N]");
    await wait_value("ta", "one two\nthree");
  });

  await run_case("visual > and < shift whole rows in V and v, and a count multiplies the shift", async () => {
    await vim_with("vv_shift", "one\n\n  two");
    await press_keys("g", "g");
    await poll_until("the caret at the start", async () => (await selection_of("ta")) === "0-0");
    await press_keys("V");
    await wait_label("vv_shift", "VIM [VL]");
    await press_keys("j");
    await poll_until("the selection of two rows", async () => (await selection_of("ta")) !== "0-3");
    const two_rows = await selection_of("ta");
    await press_keys("j");
    await poll_until("the selection of all rows", async () => (await selection_of("ta")) !== two_rows);
    expect((await selection_of("ta")) === "0-10", `all rows selected: ${await selection_of("ta")}`);
    await press_keys(">");
    await wait_label("vv_shift", "VIM [N]");
    await wait_value("ta", "    one\n\n      two");
    await press_keys("g", "g", "0");
    await poll_until("the caret at the start", async () => (await selection_of("ta")) === "0-0");
    await press_keys("v");
    await wait_label("vv_shift", "VIM [V]");
    await press_keys("j");
    await poll_until("the selection of two rows", async () => (await selection_of("ta")) !== "0-1");
    const first_j = await selection_of("ta");
    await press_keys("j");
    await poll_until("the character selection over all rows", async () => (await selection_of("ta")) !== first_j);
    expect((await selection_of("ta")) === "0-10", `all rows selected: ${await selection_of("ta")}`);
    await press_keys("2", "<");
    await wait_label("vv_shift", "VIM [N]");
    await wait_value("ta", "one\n\ntwo");
  });

  await run_case("visual J joins the rows and visual r replaces each character", async () => {
    await vim_with("vv_jr", "ab\ncd\nef");
    await press_keys("g", "g", "V", "j", "J");
    await wait_value("ta", "ab cd\nef");
    await press_keys("0", "v", "l", "r", "Z");
    await wait_value("ta", "ZZ cd\nef");
  });

  await run_case("a typed character is blocked in visual mode and a text object selects", async () => {
    await vim_with("vv_block", "hello world");
    await press_keys("0", "v", "Z", "i", "w");
    await sleep(200);
    expect((await value_of("ta")) === "hello world", `a key typed: ${await value_of("ta")}`);
    await poll_until("the word selected", async () => (await selection_of("ta")) === "0-5");
  });

  await run_case("vip selects the paragraph as whole rows and a second ip widens it over the blank rows", async () => {
    await vim_with("vv_para", "one\ntwo\n\nthree");
    await press_keys("g", "g");
    await poll_until("the caret at the start", async () => (await selection_of("ta")) === "0-0");
    await press_keys("j");
    await poll_until("the caret on the second row", async () => (await selection_of("ta")) === "4-4");
    await press_keys("v");
    await wait_label("vv_para", "VIM [V]");
    await press_keys("i", "p");
    await wait_label("vv_para", "VIM [VL]");
    await poll_until("the two rows selected", async () => (await selection_of("ta")) === "0-7");
    await press_keys("i", "p");
    await poll_until("the blank row selected too", async () => (await selection_of("ta")) === "0-8");
    await press_keys("d");
    await wait_value("ta", "three");
  });

  await run_case(". repeats the last change with its count, and a change with its typed text types it again", async () => {
    await vim_with("vv_dot", "a b c d e f g h");
    await press_keys("0", "d", "w", ".");
    await wait_value("ta", "c d e f g h");
    await press_keys("2", ".");
    await wait_value("ta", "e f g h");
    await press_keys("c", "w");
    await wait_label("vv_dot", "VIM [I]");
    await press_keys("Z", "Z");
    await wait_value("ta", "ZZ f g h");
    await escape();
    await wait_label("vv_dot", "VIM [N]");
    await press_keys("w", ".");
    await wait_value("ta", "ZZ ZZ g h");
    await wait_label("vv_dot", "VIM [N]");
    await press_keys("0", "v", "l", "d", "w", ".");
    await wait_value("ta", "  g h");
  });

  await run_case("a count before i repeats the typed text when the insert ends", async () => {
    await vim_with("vv_count", "end");
    await press_keys("0", "3", "i");
    await wait_label("vv_count", "VIM [I]");
    await press_keys("x");
    await wait_value("ta", "xend");
    await escape();
    await wait_value("ta", "xxxend");
    await wait_label("vv_count", "VIM [N]");
  });

  await run_case("a mouse selection becomes a visual selection on the next key", async () => {
    await vim_with("vv_mouse", "hello world");
    // A drag ends with a mouseup, which is what marks the selection as the user's.
    await in_active_tab(`const ta = document.getElementById("ta"); ta.setSelectionRange(0, 5); ta.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); 0`);
    await press_keys("d");
    await wait_value("ta", " world");
    await wait_label("vv_mouse", "VIM [N]");
  });

  await run_case("a selection that no mouse made collapses on the next key and starts no visual mode", async () => {
    await vim_with("vv_page_sel", "hello world");
    await in_active_tab(`document.getElementById("ta").setSelectionRange(0, 5); 0`);
    await press_keys("l");
    await poll_until("the caret one right of the start", async () => (await selection_of("ta")) === "1-1");
    expect(label_of("vv_page_sel") === "VIM [N]", `label ${label_of("vv_page_sel")}`);
  });

  await run_case("a password box takes visual, . and its inserts, which read and write no register and keep no typed text after the session", async () => {
    await vim_with("vv_pw", "keep me");
    await press_keys("0", '"', "a", "y", "w");
    await add_fields('<input id="pw" type="password" autocomplete="new-password">');
    await focus_on("pw");
    await wait_label("vv_pw", "INSERT");
    await press_keys(..."secret word");
    await wait_value("pw", "secret word");
    await press_keys(...ALT("n"));
    await wait_label("vv_pw", "VIM [N]");
    await press_keys("0", "v", "e", "d");
    await wait_value("pw", " word");
    await press_keys("0", ".");
    await wait_value("pw", "");
    await press_keys("i");
    await wait_label("vv_pw", "VIM [I]");
    await press_keys("p", "w");
    await wait_value("pw", "pw");
    await escape();
    await wait_label("vv_pw", "VIM [N]");
    await press_keys("c", "w");
    await wait_label("vv_pw", "VIM [I]");
    await press_keys("q");
    await wait_value("pw", "pq");
    await escape();
    await wait_label("vv_pw", "VIM [N]");
    await escape();
    await wait_label("vv_pw", "NORMAL");
    await focus_on("ta");
    await wait_label("vv_pw", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("vv_pw", "VIM [N]");
    await press_keys("0", ".");
    await wait_value("ta", " me");
    await press_keys("0", '"', "a", "P");
    await wait_value("ta", "keep  me");
    await sleep(200);
    expect(!(await value_of("ta")).includes("q"), "the text of the password reached another field");
  });

  await run_case("focus leaving in visual mode ends the session, and a field removed in visual mode ends it too", async () => {
    await vim_with("vv_focus", "hello world");
    await add_fields('<input id="other" type="text">');
    await press_keys("0", "v", "l");
    await wait_label("vv_focus", "VIM [V]");
    await focus_on("other");
    await wait_label("vv_focus", "INSERT");
    await in_active_tab(`document.getElementById("ta").setSelectionRange(0, 0); 0`);
    await focus_on("ta");
    await wait_label("vv_focus", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("vv_focus", "VIM [N]");
    await press_keys("v");
    await wait_label("vv_focus", "VIM [V]");
    await in_active_tab(`document.getElementById("ta").remove(); 0`);
    await press_keys("l");
    await wait_label("vv_focus", "NORMAL");
  });

  await run_case("the page changes the value in visual mode, and the selection acts on the new text", async () => {
    await vim_with("vv_change", "hello world");
    await press_keys("0", "v", "$");
    await in_active_tab(`document.getElementById("ta").value = "hi"; 0`);
    await press_keys("d");
    await wait_value("ta", "");
  });

  await run_case("a session insert whose box changes to a type with no caret reports plain insert again", async () => {
    await vim_with("vv_report", "abc", '<input id="ta" type="text">');
    await press_keys("i");
    await wait_label("vv_report", "VIM [I]");
    await in_active_tab(`document.getElementById("ta").type = "date"; 0`);
    await press_keys("q");
    await wait_label("vv_report", "INSERT");
  });
}
