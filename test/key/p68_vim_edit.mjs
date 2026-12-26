// Vim mode edits: motions, delete, change, yank and put, undo and redo through the page's own undo, and the pages that refuse an edit. Real key presses in a textarea, with Alt+N as the entry.
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["keys", "bundles"];

export async function run_cases({ open_page, press_keys, in_active_tab, wait_event, wait_takes_keys, poll_until, barrier, which_key_delay_ms, events, expect, sleep, run_case, in_background }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const value_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)})?.value ?? null`);
  const caret_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).selectionStart`);
  const wait_value = (id, expected) => poll_until(`${id} to hold ${JSON.stringify(expected)}`, async () => (await value_of(id)) === expected);
  const add_fields = (html) => in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)}); 0`);
  const focus_on = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)}).focus(); 0`);
  // A two-key command, one key at a time. For an operator the barrier proves the first key reached the page, and its F8 keeps the half-typed command. A prefix of the keymap (`g`) is cancelled by F8, so the wait is the which-key delay, which the prefix starts.
  const press_in_turn = async (page_id, first, second) => {
    await press_keys(first);
    if (first === "g") await sleep(which_key_delay_ms + 100);
    else await barrier(page_id);
    await press_keys(second);
  };
  const escape = () => press_keys("-k", "Escape");

  // A page with a textarea that holds `text`, typed in insert mode so the page's undo stack has the typing. Ends in vim mode with the caret at the end.
  const vim_with = async (id, text, extra = "") => {
    await open_page("field", id, { new_tab: true });
    await wait_label(id, "INSERT");
    await wait_takes_keys(id);
    await add_fields(`<textarea id="ta" rows="4" cols="30" ${extra}></textarea>`);
    await focus_on("ta");
    await wait_label(id, "INSERT");
    await press_keys(...text);
    await wait_value("ta", text.replace(/\n/g, "\n"));
    await press_keys(...ALT("n"));
    await wait_label(id, "VIM [N]");
  };

  await run_case("keys pressed together with the entry wait for the bundle, none is lost and none types", async () => {
    await open_page("field", "ve_first", { new_tab: true });
    await wait_label("ve_first", "INSERT");
    await wait_takes_keys("ve_first");
    await add_fields('<textarea id="ta"></textarea>');
    await focus_on("ta");
    await wait_label("ve_first", "INSERT");
    await press_keys("h", "e", "l", "l", "o");
    await wait_value("ta", "hello");
    await press_keys(...ALT("n"), "0", "x", "x", "Z");
    await wait_value("ta", "llo");
    await sleep(200);
    expect((await value_of("ta")) === "llo", `a key typed: ${await value_of("ta")}`);
    expect(label_of("ve_first") === "VIM [N]", `label ${label_of("ve_first")}`);
  });

  await run_case("the caret scrolls into view in a long textarea", async () => {
    await open_page("field", "ve_scroll", { new_tab: true });
    await wait_label("ve_scroll", "INSERT");
    await wait_takes_keys("ve_scroll");
    await add_fields(`<textarea id="ta" rows="3" cols="20">${Array.from({ length: 40 }, (_, row) => `line ${row}`).join("\n")}</textarea>`);
    await focus_on("ta");
    await wait_label("ve_scroll", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("ve_scroll", "VIM [N]");
    await press_keys("G");
    await poll_until("the textarea to scroll to the last line", async () => (await in_active_tab(`document.getElementById("ta").scrollTop`)) > 100);
    await press_keys("g", "g");
    await poll_until("the caret at the start", async () => (await caret_of("ta")) === 0);
    await sleep(300);
    const top = await in_active_tab(`document.getElementById("ta").scrollTop`);
    expect(top < 10, `scrollTop ${top} with the caret at ${await caret_of("ta")}`);
  });

  await run_case("motions, x, dw and cw plus typing edit the text, and the typed text lands as native input", async () => {
    await vim_with("ve_basic", "one two three");
    await press_keys("0", "w", "x");
    await wait_value("ta", "one wo three");
    await press_keys("d", "w");
    await wait_value("ta", "one three");
    await press_keys("c", "w");
    await wait_label("ve_basic", "VIM [I]");
    await wait_value("ta", "one ");
    await press_keys("Z", "Z");
    await wait_value("ta", "one ZZ");
    await escape();
    await wait_label("ve_basic", "VIM [N]");
    await poll_until("the caret one left of the typed text", async () => (await caret_of("ta")) === 5);
    await escape();
    await wait_label("ve_basic", "NORMAL");
  });

  await run_case("a count before and after the operator multiplies, and dd, D, r and ~ work", async () => {
    await vim_with("ve_count", "a b c d e f g h");
    await press_keys("0", "2", "d", "2", "w");
    await wait_value("ta", "e f g h");
    await press_keys("$", "r", "Z");
    await wait_value("ta", "e f g Z");
    await press_keys("0", "~");
    await wait_value("ta", "E f g Z");
    await press_keys("w", "D");
    await wait_value("ta", "E ");
    await press_keys("d", "d");
    await wait_value("ta", "");
  });

  await run_case("ci quote from a caret before the pair changes the text inside it as one native edit", async () => {
    await vim_with("ve_pair", 'say "hi" now');
    await press_keys("0", "c", "i", '"');
    await wait_label("ve_pair", "VIM [I]");
    await wait_value("ta", 'say "" now');
    await press_keys("Z");
    await wait_value("ta", 'say "Z" now');
    await escape();
    await wait_label("ve_pair", "VIM [N]");
  });

  await run_case("dip takes the paragraph under the caret as whole rows in one native edit", async () => {
    await vim_with("ve_para", "one\ntwo\n\nthree");
    await press_keys("g", "g");
    await poll_until("the caret at the start", async () => (await caret_of("ta")) === 0);
    await press_keys("j");
    await poll_until("the caret on the second row", async () => (await caret_of("ta")) === 4);
    await press_keys("d", "i", "p");
    await wait_value("ta", "\nthree");
  });

  await run_case("% and } move from the keymap, and d} after an operator takes whole rows", async () => {
    await vim_with("ve_pmove", "(a b) c\nd\n\ne");
    await press_in_turn("ve_pmove", "g", "g");
    await poll_until("the caret at the start", async () => (await caret_of("ta")) === 0);
    await press_keys("%");
    await poll_until("the caret on the closing bracket", async () => (await caret_of("ta")) === 4);
    await press_keys("}");
    await poll_until("the caret on the empty row", async () => (await caret_of("ta")) === 10);
    await press_keys("{");
    await poll_until("the caret back at the start", async () => (await caret_of("ta")) === 0);
    await press_in_turn("ve_pmove", "d", "}");
    await wait_value("ta", "\ne");
  });

  await run_case("* and n search for the word from the keymap, and d with N takes the text up to the match against the direction", async () => {
    await vim_with("ve_search", "foo bar foo qux foo");
    await press_in_turn("ve_search", "g", "g");
    await poll_until("the caret at the start", async () => (await caret_of("ta")) === 0);
    await press_keys("*");
    await poll_until("the caret on the second foo", async () => (await caret_of("ta")) === 8);
    await press_keys("n");
    await poll_until("the caret on the last foo", async () => (await caret_of("ta")) === 16);
    await press_keys("#");
    await poll_until("the caret back on the second foo", async () => (await caret_of("ta")) === 8);
    await press_keys("n");
    await poll_until("the caret on the first foo", async () => (await caret_of("ta")) === 0);
    await press_in_turn("ve_search", "d", "N");
    await wait_value("ta", "foo qux foo");
  });

  await run_case("the last search survives an insert, so n after i and Escape still searches", async () => {
    await vim_with("ve_search_insert", "foo bar foo");
    await press_in_turn("ve_search_insert", "g", "g");
    await poll_until("the caret at the start", async () => (await caret_of("ta")) === 0);
    await press_keys("*");
    await poll_until("the caret on the second foo", async () => (await caret_of("ta")) === 8);
    await press_keys("i");
    await wait_label("ve_search_insert", "VIM [I]");
    await escape();
    await wait_label("ve_search_insert", "VIM [N]");
    await press_keys("n");
    await poll_until("the caret on the search match after the insert", async () => (await caret_of("ta")) === 8);
  });

  await run_case("u is one page undo, ctrl-r one page redo, each times its count", async () => {
    await vim_with("ve_undo", "alpha beta gamma");
    await press_keys("0", "d", "w");
    await wait_value("ta", "beta gamma");
    await press_keys("$", "x");
    await wait_value("ta", "beta gamm");
    await press_keys("u");
    await wait_value("ta", "beta gamma");
    await poll_until("the caret placed after the undo", async () => (await caret_of("ta")) === (await in_active_tab(`document.getElementById("ta").selectionEnd`)));
    await press_keys("u");
    await wait_value("ta", "alpha beta gamma");
    await press_keys(...CTRL("r"));
    await wait_value("ta", "beta gamma");
    await press_keys("u", "2", ...CTRL("r"));
    await wait_value("ta", "beta gamm");
    await press_keys("2", "u");
    await wait_value("ta", "alpha beta gamma");
  });

  await run_case("cw with its typing, A and o are each one u, and ctrl-r puts each back", async () => {
    await vim_with("ve_undo_insert", "one two three");
    const insert_then_undo = async (keys, typed, after, before) => {
      await press_keys(...keys);
      await wait_label("ve_undo_insert", "VIM [I]");
      await press_keys(...typed);
      await wait_value("ta", after);
      await escape();
      await wait_label("ve_undo_insert", "VIM [N]");
      await press_keys("u");
      await wait_value("ta", before);
      await sleep(200);
      expect((await value_of("ta")) === before, `u took more than the command: ${JSON.stringify(await value_of("ta"))}`);
      await press_keys(...CTRL("r"));
      await wait_value("ta", after);
    };
    await press_keys("0");
    await poll_until("the caret at the start", async () => (await caret_of("ta")) === 0);
    await insert_then_undo(["c", "w"], "foo", "foo two three", "one two three");
    await insert_then_undo(["A"], "!", "foo two three!", "foo two three");
    await insert_then_undo(["o"], "xy", "foo two three!\nxy", "foo two three!");
  });

  // Firefox joins the typing of the second insert to the first, so no step of the page ends between the two commands.
  await run_case("u of two inserts that Firefox joined takes the whole change before them, and a Ctrl+Z into a change leaves u and Ctrl+R whole", async () => {
    const page_id = "ve_undo_joined";
    await vim_with(page_id, "abc def");
    const insert = async (keys, typed, after) => {
      await press_keys(...keys);
      await wait_label(page_id, "VIM [I]");
      await press_keys(...typed);
      await wait_value("ta", after);
    };
    const settled = async (key, expected) => {
      await press_keys(...key);
      await wait_value("ta", expected);
      await sleep(150);
      expect((await value_of("ta")) === expected, `${key} went on to ${JSON.stringify(await value_of("ta"))}`);
    };
    await press_keys("0");
    await poll_until("the caret at the start", async () => (await caret_of("ta")) === 0);
    await insert(["c", "w"], "one", "one def");
    await escape();
    await wait_label(page_id, "VIM [N]");
    await insert(["a"], ["-k", "space", "t", "w", "o"], "one two def");
    await escape();
    await wait_label(page_id, "VIM [N]");
    await settled(["u"], "abc def");
    await settled(CTRL("r"), "one two def");
    await settled(["u"], "abc def");
    await insert(["c", "w"], "xy", "xy def");
    await escape();
    await wait_label(page_id, "VIM [N]");
    await press_keys("i");
    await wait_label(page_id, "VIM [I]");
    await press_keys(...CTRL("z"));
    await wait_value("ta", " def");
    await escape();
    await wait_label(page_id, "VIM [N]");
    await settled(CTRL("r"), "xy def");
    await settled(["u"], "abc def");
  });

  // Enters vim mode in a field that just got the focus.
  const enter_vim = async (page_id, field) => {
    await focus_on(field);
    await wait_label(page_id, "INSERT");
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
  };
  const u_to = async (field, expected) => {
    await press_keys("u");
    await wait_value(field, expected);
    await sleep(150);
    expect((await value_of(field)) === expected, `u went on to ${JSON.stringify(await value_of(field))}`);
  };

  await run_case("an insert that the focus leaves without Escape is one u when the user comes back", async () => {
    const page_id = "ve_undo_left";
    await vim_with(page_id, "abc def");
    await add_fields('<textarea id="tb"></textarea>');
    await press_keys("0", "x");
    await wait_value("ta", "bc def");
    await press_keys("c", "w");
    await wait_label(page_id, "VIM [I]");
    await press_keys("f", "o", "o");
    await wait_value("ta", "foo def");
    await focus_on("tb");
    await wait_label(page_id, "INSERT");
    await enter_vim(page_id, "ta");
    await u_to("ta", "bc def");
    await u_to("ta", "abc def");
    await press_keys(...CTRL("r"), ...CTRL("r"));
    await wait_value("ta", "foo def");
  });

  await run_case("a Replace run that the focus leaves without Escape takes no command of another field with it", async () => {
    const page_id = "ve_replace_left";
    await vim_with(page_id, "wxyz");
    await add_fields('<textarea id="tb">abcd</textarea>');
    await press_keys("0", "x");
    await wait_value("ta", "xyz");
    await enter_vim(page_id, "tb");
    await press_keys("0", "R", "Q");
    await wait_value("tb", "Qbcd");
    await enter_vim(page_id, "ta");
    await press_keys("0", "R", "Z");
    await wait_value("ta", "Zyz");
    await escape();
    await wait_label(page_id, "VIM [N]");
    await u_to("ta", "xyz");
    await u_to("ta", "wxyz");
    await enter_vim(page_id, "tb");
    await u_to("tb", "abcd");
  });

  await run_case("o in a one-line input is a u of its own, though the line break stays out", async () => {
    const page_id = "ve_input_open";
    await vim_with(page_id, "keep");
    await add_fields('<input id="line" value="foo">');
    await enter_vim(page_id, "line");
    await press_keys("0", "x");
    await wait_value("line", "oo");
    await press_keys("o");
    await wait_label(page_id, "VIM [I]");
    await press_keys("h", "i");
    await wait_value("line", "oohi");
    await escape();
    await wait_label(page_id, "VIM [N]");
    await u_to("line", "oo");
    await u_to("line", "foo");
  });

  await run_case("R types over the text, Backspace puts it back, Escape counts, . types the net text and u undoes the whole run", async () => {
    await vim_with("ve_replace", "abcdefghij");
    await press_keys("0", "R", "x", "y", "z");
    await wait_value("ta", "xyzdefghij");
    await press_keys("-k", "BackSpace");
    await wait_value("ta", "xycdefghij");
    await escape();
    await poll_until("the caret on the last typed character", async () => (await caret_of("ta")) === 1);
    await wait_label("ve_replace", "VIM [N]");
    await press_keys("l", ".");
    await wait_value("ta", "xyxyefghij");
    await press_keys("u");
    await wait_value("ta", "xycdefghij");
    await press_keys("u");
    await wait_value("ta", "abcdefghij");
    await press_keys("0", "2", "R", "q", "r");
    await escape();
    await wait_value("ta", "qrqrefghij");
    await press_keys("u");
    await wait_value("ta", "abcdefghij");
  });

  await run_case("an arrow inside R moves the caret and stays in R, and u takes one run at a time", async () => {
    await vim_with("ve_replace_arrow", "abcdefghij");
    await press_keys("0", "R", "x", "y", "-k", "Left", "z");
    await wait_value("ta", "xzcdefghij");
    await escape();
    await press_keys("u");
    await wait_value("ta", "xycdefghij");
    await press_keys("u");
    await wait_value("ta", "abcdefghij");
  });

  await run_case("xx at one caret and then u undoes one delete: a delete over a selection does not merge with the one before", async () => {
    await vim_with("ve_merge", "abcdef");
    await press_keys("0", "x", "x");
    await wait_value("ta", "cdef");
    await press_keys("u");
    await wait_value("ta", "bcdef");
    await sleep(200);
    expect((await value_of("ta")) === "bcdef", `u undid more than one delete: ${await value_of("ta")}`);
  });

  await run_case("a selection the page made collapses on the next key, and ctrl-[ clears a half-typed operator and keeps the mode", async () => {
    await vim_with("ve_sel", "hello world");
    await in_active_tab(`document.getElementById("ta").setSelectionRange(0, 5); 0`);
    await press_keys("l");
    await poll_until("the selection collapsed with the caret moved", async () => (await caret_of("ta")) === 1);
    expect(label_of("ve_sel") === "VIM [N]", `a selection of the page started visual mode: ${label_of("ve_sel")}`);
    await press_keys("i");
    await wait_label("ve_sel", "VIM [I]");
    await press_keys("Z");
    await wait_value("ta", "hZello world");
    await press_keys(...ALT("n"));
    await wait_label("ve_sel", "VIM [N]");
    await press_keys("d", ...CTRL("["));
    await sleep(200);
    expect(label_of("ve_sel") === "VIM [N]", `ctrl-[ left the mode: ${label_of("ve_sel")}`);
    await press_keys("w");
    expect((await value_of("ta")) === "hZello world", "w after the cleared operator edited the text");
  });

  await run_case("page Ctrl+Z undoes an edit of the mode, and yank and put go through the register store", async () => {
    await vim_with("ve_reg", "one two three");
    await press_keys("0", "y", "w", "$", "p");
    await wait_value("ta", "one two threeone ");
    await press_keys(...CTRL("z"));
    await wait_value("ta", "one two three");
    await press_keys("0", '"', "a", "y", "y", "$", '"', "a", "p");
    await wait_value("ta", "one two three\none two three");
  });

  await run_case("a password box takes edits and leaves the registers alone", async () => {
    await vim_with("ve_pw", "keep me");
    await press_keys("0", "y", "w");
    await add_fields('<input id="pw" type="password">');
    await focus_on("pw");
    await wait_label("ve_pw", "INSERT");
    await press_keys("s", "e", "c", "r", "e", "t");
    await press_keys(...ALT("n"));
    await wait_label("ve_pw", "VIM [N]");
    await press_keys("0", "d", "w");
    await wait_value("pw", "");
    await focus_on("ta");
    await wait_label("ve_pw", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("ve_pw", "VIM [N]");
    await press_keys("0", "P");
    await wait_value("ta", "keep keep me");
  });

  await run_case("a page that cancels beforeinput refuses the edit: a toast, vim mode stays, the text as it was", async () => {
    await vim_with("ve_cancel", "hello");
    await in_active_tab(`document.getElementById("ta").addEventListener("beforeinput", (event) => event.preventDefault()); 0`);
    const mark = events.length;
    await press_keys("0", "x");
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === "ve_cancel", "the toast of the cancelled edit");
    await sleep(200);
    expect(label_of("ve_cancel") === "VIM [N]", `the refusal left the session: ${label_of("ve_cancel")}`);
    expect((await value_of("ta")) === "hello", `the text changed: ${await value_of("ta")}`);
  });

  await run_case("a page that resets the value in its input handler leaves the session in vim mode with a toast", async () => {
    await vim_with("ve_reset", "hello");
    await in_active_tab(`document.getElementById("ta").addEventListener("input", (event) => { if (event.inputType !== "historyUndo") event.target.value = "hello"; }); 0`);
    const mark = events.length;
    await press_keys("0", "x");
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === "ve_reset", "the toast of the reset edit");
    await sleep(200);
    expect(label_of("ve_reset") === "VIM [N]", `the refusal left the session: ${label_of("ve_reset")}`);
  });

  // Firefox joins "12" and the "34" of `A` into one undo step, so the walk of `u` meets the empty field, and the page's write clears the history.
  const fill_empty = `document.getElementById("ta").addEventListener("input", (event) => { if (event.target.value === "") event.target.value = "0"; }); 0`;
  const append = async (page_id, typed, after) => {
    await press_keys("A");
    await wait_label(page_id, "VIM [I]");
    await press_keys(...typed);
    await wait_value("ta", after);
    await escape();
    await wait_label(page_id, "VIM [N]");
  };
  // The toast text sits in a closed shadow root, which the extension's own world can read.
  const wait_toast_text = (text) => poll_until(`the toast ${text}`, () => in_active_tab(`[...document.documentElement.children].some((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent.includes(${JSON.stringify(text)}))`));

  await run_case("a page that fills an empty field does not lose the text at u, and u and ctrl-r stop there, also after a new edit", async () => {
    await vim_with("ve_fill", "12");
    await in_active_tab(fill_empty);
    await append("ve_fill", "34", "1234");
    await press_keys("u");
    await wait_value("ta", "12");
    await press_keys("u");
    await wait_toast_text("Nothing to undo");
    await press_keys(...CTRL("r"));
    await wait_toast_text("Nothing to redo");
    expect((await value_of("ta")) === "12", `u or ctrl-r went on: ${await value_of("ta")}`);
    await press_keys("0", "x");
    await wait_value("ta", "2");
    await press_keys("u");
    await wait_value("ta", "12");
    await press_keys("u");
    await sleep(200);
    expect((await value_of("ta")) === "12", `u after the new edit went on: ${await value_of("ta")}`);
    await in_active_tab(`document.getElementById("ta").blur(); 0`);
    await focus_on("ta");
    await wait_label("ve_fill", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("ve_fill", "VIM [N]");
    await press_keys("u");
    await sleep(200);
    expect((await value_of("ta")) === "12", `u after a new entry went on: ${await value_of("ta")}`);
  });

  await run_case("two appends in a row on such a page: u takes back the last one only", async () => {
    await vim_with("ve_fill_twice", "12");
    await in_active_tab(fill_empty);
    await append("ve_fill_twice", "34", "1234");
    await append("ve_fill_twice", "56", "123456");
    await press_keys("u");
    await wait_value("ta", "1234");
    await sleep(200);
    expect((await value_of("ta")) === "1234", `the text went: ${await value_of("ta")}`);
  });

  for (const [kind, html] of [["textarea", '<textarea id="refilled"></textarea>'], ["input", '<input id="refilled">']])
    for (const [name, keys, count, typed] of [["an insert", "iOrder", [], "Order"], ["a Replace run", "ROrder", [], "Order"], ["3u over a Replace run and an x", "ROrder", ["3"], "Orde"]])
      await run_case(`${kind}: u in a field that fills itself when empty puts the typed text back after ${name}, and redo and the next u leave it`, async () => {
        const page_id = `ve_refill_${kind}_${keys[0]}${count.length}`;
        await vim_with(page_id, "a");
        await escape();
        await add_fields(html);
        await in_active_tab(`document.getElementById("refilled").addEventListener("input", (event) => { if (event.target.value === "") event.target.value = "0"; }); 0`);
        await focus_on("refilled");
        await wait_label(page_id, "INSERT");
        await press_keys(...ALT("n"));
        await wait_label(page_id, "VIM [N]");
        await press_keys(...keys);
        await wait_value("refilled", "Order");
        await escape();
        await wait_label(page_id, "VIM [N]");
        if (count.length) await press_keys("x");
        await wait_value("refilled", typed);
        await press_keys(...count, "u");
        await wait_toast_text("The undo went past the change and could not return");
        await wait_value("refilled", typed);
        await press_keys(...CTRL("r"));
        await wait_toast_text("Nothing to redo");
        await press_keys("u");
        await wait_toast_text("Nothing to undo");
        expect((await value_of("refilled")) === typed, `the text went: ${await value_of("refilled")}`);
      });

  await run_case("a page that replaces an emptied field during u gets no text in the new one", async () => {
    await vim_with("ve_fill_replace", "12");
    await in_active_tab(`document.getElementById("ta").addEventListener("input", (event) => { if (event.target.value !== "") return; const next = event.target.cloneNode(); next.value = "new"; event.target.replaceWith(next); next.focus(); }); 0`);
    await append("ve_fill_replace", "34", "1234");
    await press_keys("u");
    await wait_value("ta", "new");
    await sleep(200);
    expect((await value_of("ta")) === "new", `the new field got text: ${await value_of("ta")}`);
  });

  await run_case("a page that formats the earlier text keeps its form at u, alone and after a macro, and the next u does not lose it", async () => {
    await in_background(`browser.storage.local.set({ desertfox_register_a: [{ id: "vim.keys", args: { mode: "vim", keys: "x" } }] })`);
    for (const [page_id, keys] of [["ve_format", ["x"]], ["ve_format_macro", ["@", "a"]]]) {
      await vim_with(page_id, "1");
      await in_active_tab(`{ const field = document.getElementById("ta"); field.value = "1234"; field.addEventListener("input", () => { const text = field.value.replace(/\\D/g, "").replace(/\\B(?=(\\d{3})+$)/g, ","); if (text !== field.value) field.value = text; }); } 0`);
      await press_keys("0", ...keys);
      await wait_value("ta", "234");
      await sleep(300);
      await press_keys("u");
      await wait_value("ta", "1,234");
      await press_keys("u");
      await sleep(200);
      expect((await value_of("ta")) === "1,234", `${page_id}: the text went: ${await value_of("ta")}`);
    }
  });

  await run_case("a maxlength box refuses text that does not fit and stays in the mode, and a read-only box takes motions only", async () => {
    await vim_with("ve_limit", "ab", 'maxlength="4"');
    await press_keys("0", "y", "w", "$", "p");
    await wait_value("ta", "abab");
    const mark = events.length;
    await press_keys("p");
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === "ve_limit", "the full toast");
    expect(label_of("ve_limit") === "VIM [N]", `label ${label_of("ve_limit")}`);
    // The reporter sends one event as a notice appears, so the next case waits for this one to go.
    await wait_event(mark, (event) => event.type === "toast_gone" && event.page_id === "ve_limit", "the full toast to go");
    expect((await value_of("ta")) === "abab", `the text: ${await value_of("ta")}`);
    await add_fields('<textarea id="ro" readonly>read only</textarea>');
    await escape();
    await wait_label("ve_limit", "NORMAL");
    await focus_on("ro");
    await wait_label("ve_limit", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("ve_limit", "VIM [N]");
    await press_keys("0", "l", "l");
    await poll_until("the caret at 2", async () => (await caret_of("ro")) === 2);
    const mark_ro = events.length;
    await press_keys("x");
    await wait_event(mark_ro, (event) => event.type === "toast" && event.page_id === "ve_limit", "the read-only toast");
    expect((await value_of("ro")) === "read only", "the read-only box changed");
    expect(label_of("ve_limit") === "VIM [N]", `label ${label_of("ve_limit")}`);
  });

  await run_case("the page changes the value between d and w, the field is removed, and entering again leaves no pending operator", async () => {
    await vim_with("ve_between", "one two");
    await press_keys("0", "d");
    await in_active_tab(`const ta = document.getElementById("ta"); ta.value = "xx yy zz"; ta.setSelectionRange(0, 0); 0`);
    await press_keys("w");
    await wait_value("ta", "yy zz");
    await press_keys("d");
    await escape();
    await sleep(100);
    expect(label_of("ve_between") === "VIM [N]", `Escape with an operator pending left the mode: ${label_of("ve_between")}`);
    await press_keys("w");
    expect((await value_of("ta")) === "yy zz", "w after the cleared operator edited the text");
    await press_keys("d");
    await in_active_tab(`document.getElementById("ta").remove(); 0`);
    await press_keys("w");
    await wait_label("ve_between", "NORMAL");
  });
}
