// Vim block visual mode (Ctrl-V) in a textarea: the VIM [VB] label, I, A, $A, d, c, r and `.` over several rows, the first Ctrl-V that loads the bundle, and a contenteditable box that takes it. Real key presses, Alt+N as the entry. Set DESERTFOX_SHOT_DIR to also save screenshots of the drawn block.
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["keys", "bundles", "vim"];

export async function run_cases(context) {
  const { open_page, press_keys, in_active_tab, wait_takes_keys, poll_until, events, expect, sleep, run_case, take_shot } = context;
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const value_of = (id) => in_active_tab(`document.getElementById(${JSON.stringify(id)})?.value ?? null`);
  const wait_value = (id, expected) => poll_until(`${id} to hold ${JSON.stringify(expected)}`, async () => (await value_of(id)) === expected);
  const selection_of = (id) => in_active_tab(`((el) => el.selectionStart + "-" + el.selectionEnd)(document.getElementById(${JSON.stringify(id)}))`);
  const wait_selection = (id, expected) => poll_until(`${id} selection ${expected}`, async () => (await selection_of(id)) === expected);
  const escape = () => press_keys("-k", "Escape");
  // One motion, then a wait until the box's selection has moved, so the next key never races it.
  const step = async (...keys) => {
    const before = await selection_of("ta");
    await press_keys(...keys);
    await poll_until(`the selection to move from ${before}`, async () => (await selection_of("ta")) !== before);
  };
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;

  // A textarea that holds `rows`, typed in insert mode, with the caret at the start of the text, in vim mode.
  const vim_with = async (id, rows, field = '<textarea id="ta" rows="6" cols="30"></textarea>') => {
    await open_page("field", id, { new_tab: true });
    await wait_label(id, "INSERT");
    await wait_takes_keys(id);
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(field)}); document.getElementById("ta").focus(); 0`);
    await wait_label(id, "INSERT");
    for (const [index, row] of rows.entries()) {
      if (index > 0) await press_keys("-k", "Return");
      await press_keys(...row);
    }
    await wait_value("ta", rows.join("\n"));
    await press_keys(...ALT("n"));
    await wait_label(id, "VIM [N]");
    await press_keys("g", "g", "0");
  };

  await run_case("Ctrl-V shows VIM [VB], and Ctrl-V or Escape leaves it", async () => {
    await vim_with("vb_label", ["abcdef", "ab", "abcdefgh"]);
    await press_keys(...CTRL("v"));
    await wait_label("vb_label", "VIM [VB]");
    await press_keys(...CTRL("v"));
    await wait_label("vb_label", "VIM [N]");
    await press_keys(...CTRL("v"), "j");
    await wait_label("vb_label", "VIM [VB]");
    await escape();
    await wait_label("vb_label", "VIM [N]");
  });

  await run_case("I types in every row at the left column and skips a short row", async () => {
    await vim_with("vb_insert", ["abcdef", "ab", "abcdefgh"]);
    await press_keys("l", "l", "l", ...CTRL("v"), "j", "j", "I");
    await wait_label("vb_insert", "VIM [I]");
    await press_keys("X", "Y");
    await wait_value("ta", "abcXYdef\nab\nabcdefgh");
    await escape();
    await wait_label("vb_insert", "VIM [N]");
    await wait_value("ta", "abcXYdef\nab\nabcXYdefgh");
  });

  await run_case("A pads a short row, $A types at every row's end, and a block c types in every row", async () => {
    await vim_with("vb_append", ["abcdef", "ab", "abcdefgh"]);
    await press_keys("l", "l", "l", ...CTRL("v"), "j", "j", "A");
    await wait_label("vb_append", "VIM [I]");
    await press_keys("X");
    await wait_value("ta", "abcdXef\nab\nabcdefgh");
    await escape();
    await wait_label("vb_append", "VIM [N]");
    await wait_value("ta", "abcdXef\nab  X\nabcdXefgh");
    await press_keys("g", "g", "0", ...CTRL("v"), "j", "j", "$", "A");
    await wait_label("vb_append", "VIM [I]");
    await press_keys("Z");
    await wait_value("ta", "abcdXefZ\nab  X\nabcdXefgh");
    await escape();
    await wait_label("vb_append", "VIM [N]");
    await wait_value("ta", "abcdXefZ\nab  XZ\nabcdXefghZ");
    await press_keys("g", "g", "0", ...CTRL("v"), "j", "j", "l", "c");
    await wait_label("vb_append", "VIM [I]");
    await press_keys("Q");
    await wait_value("ta", "QcdXefZ\n  XZ\ncdXefghZ");
    await escape();
    await wait_value("ta", "QcdXefZ\nQ  XZ\nQcdXefghZ");
  });

  await run_case("d, r and ~ act on the covered part of each row, and . repeats the block from the caret", async () => {
    await vim_with("vb_ops", ["abcdef", "abcdef", "abcdef", "abcdef"]);
    await press_keys(...CTRL("v"), "j", "l", "d");
    await wait_value("ta", "cdef\ncdef\nabcdef\nabcdef");
    await press_keys("j", "j", ".");
    await wait_value("ta", "cdef\ncdef\ncdef\ncdef");
    await press_keys("g", "g", ...CTRL("v"), "j", "r", "Z");
    await wait_value("ta", "Zdef\nZdef\ncdef\ncdef");
    await press_keys("l", ...CTRL("v"), "j", "~");
    await wait_value("ta", "ZDef\nZDef\ncdef\ncdef");
  });

  await run_case("u after a block I, A or c takes the command back in one step, and Ctrl-R puts it back", async () => {
    const rows = ["abcdef", "ab", "abcdefgh"];
    for (const [key, first, after] of [
      ["I", "XYabcdef\nab\nabcdefgh", "XYabcdef\nXYab\nXYabcdefgh"],
      ["A", "aXYbcdef\nab\nabcdefgh", "aXYbcdef\naXYb\naXYbcdefgh"],
      ["c", "XYbcdef\nb\nbcdefgh", "XYbcdef\nXYb\nXYbcdefgh"],
    ]) {
      const id = `vb_undo_${key}`;
      await vim_with(id, rows);
      await press_keys(...CTRL("v"));
      await wait_label(id, "VIM [VB]");
      await step("j");
      await step("j");
      await press_keys(key);
      await wait_label(id, "VIM [I]");
      await press_keys("X", "Y");
      await wait_value("ta", first);
      await escape();
      await wait_label(id, "VIM [N]");
      await wait_value("ta", after);
      await press_keys("u");
      await wait_value("ta", rows.join("\n"));
      await sleep(200);
      expect((await value_of("ta")) === rows.join("\n"), `${key}: u took more than the command: ${JSON.stringify(await value_of("ta"))}`);
      await press_keys(...CTRL("r"));
      await wait_value("ta", after);
    }
  });

  await run_case("U and u change the case of the covered part of each row and O keeps the block's width on a short row", async () => {
    await vim_with("vb_case", ["abcdef", "ab", "abcdefgh"]);
    await press_keys("l", ...CTRL("v"));
    await wait_label("vb_case", "VIM [VB]");
    await press_keys("j", "j", "l");
    await wait_selection("ta", "11-13");
    await press_keys("U");
    await wait_label("vb_case", "VIM [N]");
    await wait_value("ta", "aBCdef\naB\naBCdefgh");
    await press_keys("g", "g", "l", ...CTRL("v"));
    await wait_label("vb_case", "VIM [VB]");
    await press_keys("j", "j", "l");
    await wait_selection("ta", "11-13");
    await press_keys("u");
    await wait_label("vb_case", "VIM [N]");
    await wait_value("ta", "abcdef\nab\nabcdefgh");
    await vim_with("vb_case_o", ["ab", "abcdef", "uvwxyz"]);
    await press_keys(...CTRL("v"));
    await wait_label("vb_case_o", "VIM [VB]");
    await press_keys("j", "l", "l", "l");
    await wait_selection("ta", "3-7");
    await press_keys("O");
    await wait_selection("ta", "3-6");
    await press_keys("U");
    await wait_label("vb_case_o", "VIM [N]");
    await wait_value("ta", "AB\nABCdef\nuvwxyz");
  });

  await run_case("block > and < shift the covered part of each row by the indent, and . repeats", async () => {
    await vim_with("vb_shift", ["abcdef", "ab", "abcdefgh"]);
    await step("l");
    await step("l");
    await press_keys(...CTRL("v"));
    await wait_label("vb_shift", "VIM [VB]");
    await step("j");
    await step("j");
    await wait_selection("ta", "12-13");
    await press_keys(">");
    await wait_label("vb_shift", "VIM [N]");
    await wait_value("ta", "ab    cdef\nab    \nab    cdefgh");
    await step("g", "g");
    await step("l");
    await step("l");
    await press_keys(...CTRL("v"));
    await wait_label("vb_shift", "VIM [VB]");
    await step("j");
    await step("j");
    await wait_selection("ta", "20-21");
    await press_keys("<");
    await wait_label("vb_shift", "VIM [N]");
    await wait_value("ta", "abcdef\nab\nabcdefgh");
    await step("g", "g");
    await press_keys(...CTRL("v"));
    await wait_label("vb_shift", "VIM [VB]");
    await step("j");
    await wait_selection("ta", "7-8");
    await press_keys(">");
    await wait_label("vb_shift", "VIM [N]");
    await wait_value("ta", "    abcdef\n    ab\nabcdefgh");
    await step("j");
    await step("j");
    await press_keys(".");
    await wait_value("ta", "    abcdef\n    ab\n    abcdefgh");
  });

  await run_case("a block yank goes back in with p and P as a block, padded to its width, and the rows past the end are added", async () => {
    await vim_with("vb_put", ["abcd", "efgh", "ijkl"]);
    await press_keys(...CTRL("v"));
    await wait_label("vb_put", "VIM [VB]");
    await step("j");
    await step("l");
    await wait_selection("ta", "6-7");
    await press_keys("y");
    await wait_label("vb_put", "VIM [N]");
    await step("G");
    await step("$");
    await press_keys("p");
    await wait_value("ta", "abcd\nefgh\nijklab\n    ef");
    await step("g", "g");
    await press_keys("P");
    await wait_value("ta", "ababcd\nefefgh\nijklab\n    ef");
  });

  await run_case("p over a block takes its place and stores the replaced block as a block", async () => {
    await vim_with("vb_replace", ["abcd", "efgh", "ijkl", "mnop"]);
    await press_keys(...CTRL("v"));
    await wait_label("vb_replace", "VIM [VB]");
    await step("j");
    await step("l");
    await press_keys("y");
    await wait_label("vb_replace", "VIM [N]");
    await step("j");
    await step("j");
    await press_keys(...CTRL("v"));
    await wait_label("vb_replace", "VIM [VB]");
    await step("j");
    await step("l");
    await press_keys("p");
    await wait_label("vb_replace", "VIM [N]");
    await wait_value("ta", "abcd\nefgh\nabkl\nefop");
    await step("g", "g");
    await press_keys("P");
    await wait_value("ta", "ijabcd\nmnefgh\nabkl\nefop");
  });

  await run_case("a block in a contenteditable box starts, shows VIM [VB] and leaves on Escape", async () => {
    const page_id = "vb_rich";
    await open_page("rich", page_id, { new_tab: true });
    await wait_label(page_id, "INSERT");
    await wait_takes_keys(page_id);
    await in_active_tab(`document.getElementById("box").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    // The drawn rows are a popover layer of the bundle, shown beside the badge's: a block over two rows opens one more, and leaving the mode closes it.
    const open_layers = () => in_active_tab(`document.querySelectorAll("[popover]:popover-open").length`);
    const before = await open_layers();
    await press_keys(...CTRL("v"));
    await wait_label(page_id, "VIM [VB]");
    await press_keys("j");
    await poll_until("the drawn block layer", async () => (await open_layers()) === before + 1);
    await escape();
    await wait_label(page_id, "VIM [N]");
    await poll_until("the drawn block layer closed", async () => (await open_layers()) === before);
  });

  if (shot_dir) {
    await run_case("screenshots of the drawn block: plain, scrolled and with a wrapped row", async () => {
      await vim_with("vb_shots", ["abcdef", "ab", "abcdefgh", "abcdefghijklmnopqrstuvwxyzabcdefghijkl", "abcdef", "abcdef"], '<textarea id="ta" rows="4" cols="20" style="font: 16px monospace; padding: 6px; overflow: auto"></textarea>');
      await press_keys("l", "l", ...CTRL("v"), "j", "j", "j", "l");
      await wait_label("vb_shots", "VIM [VB]");
      await sleep(300);
      await take_shot(`${shot_dir}/block-plain.png`);
      await press_keys("j", "j");
      await sleep(300);
      await take_shot(`${shot_dir}/block-scrolled.png`);
      await in_active_tab(`document.getElementById("ta").style.width = "120px"; 0`);
      await sleep(300);
      await take_shot(`${shot_dir}/block-narrow.png`);
      await escape();
      await wait_label("vb_shots", "VIM [N]");
      await sleep(200);
      await take_shot(`${shot_dir}/block-gone.png`);
    });

    await run_case("screenshots of the drawn block in a contenteditable box: whole and scrolled", async () => {
      await open_page("rich", "rich_plain_scroll_shots", { new_tab: true });
      await wait_label("rich_plain_scroll_shots", "INSERT");
      await wait_takes_keys("rich_plain_scroll_shots");
      await in_active_tab(`document.getElementById("box").focus(); 0`);
      await press_keys(...ALT("n"));
      await wait_label("rich_plain_scroll_shots", "VIM [N]");
      await press_keys("g", "g", "0", "l", "l", ...CTRL("v"));
      await wait_label("rich_plain_scroll_shots", "VIM [VB]");
      await press_keys("j", "j", "l");
      await poll_until("the drawn block layer", async () => (await in_active_tab(`document.querySelectorAll("[popover]:popover-open").length`)) >= 2);
      await sleep(300);
      await take_shot(`${shot_dir}/block-rich.png`);
      await press_keys("j", "j", "j", "j");
      await sleep(200);
      // The page scrolls its host: the drawn rows follow it and the rows scrolled out are clipped.
      await in_active_tab(`document.getElementById("box").scrollTop = 120; 0`);
      await sleep(300);
      await take_shot(`${shot_dir}/block-rich-scrolled.png`);
      await escape();
      await wait_label("rich_plain_scroll_shots", "VIM [N]");
    });
  }
}
