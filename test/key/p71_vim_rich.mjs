// Vim mode in contenteditable boxes: the `vim_rich` bundle reads the host as flat text and edits it with the page's own editing commands. Real key presses, Alt+N as the entry. The /rich fixture (rich_pages.mjs) has a bare host and a small stand-in for a framework editor that rebuilds its DOM from its own model and keeps its own history.
import { ALT, CTRL } from "./harness.mjs";
import { click_element } from "./native_click.mjs";

export const areas = ["keys", "vim"];

const START = ["one two", "three four", "five"];

export async function run_cases({ open_page, press_keys, in_active_tab, poll_until, wait_takes_keys, wait_event, events, expect, sleep, run_case, rdp }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const lines_of = () => in_active_tab(`document.body.dataset.doc`);
  const wait_lines = (expected) => poll_until(`lines ${JSON.stringify(expected)}`, async () => (await lines_of()) === JSON.stringify(expected));
  const escape = () => press_keys("-k", "Escape");
  const caret_of = () => in_active_tab(`((s) => [...document.querySelectorAll("#box > *")].indexOf(s.focusNode?.parentElement?.closest("#box > *") ?? s.focusNode) + ":" + s.focusOffset)(getSelection())`);

  // A page with the host focused and holding START, entered into vim mode and ready for a command of several keys: only the bundle reports a visual part, so `v` proves the session is up.
  async function enter(page_id) {
    await open_page("rich", page_id, { new_tab: true });
    await wait_label(page_id, "INSERT");
    await wait_takes_keys(page_id);
    await in_active_tab(`document.getElementById("box").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await press_keys("v");
    await wait_label(page_id, "VIM [V]");
    await escape();
    await wait_label(page_id, "VIM [N]");
  }

  // The same keys on a bare host and on the framework stand-in, which proves the edits reach a host that owns its DOM.
  for (const kind of ["plain", "model"]) {
    await run_case(`${kind}: a word, a character and a line delete, and the caret stays right after each rebuild`, async () => {
      await enter(`rich_${kind}_delete`);
      await press_keys("0", "d", "w");
      await wait_lines(["two", "three four", "five"]);
      await press_keys("x");
      await wait_lines(["wo", "three four", "five"]);
      await press_keys("x");
      await wait_lines(["o", "three four", "five"]);
      await press_keys("j", "d", "d");
      await wait_lines(["o", "five"]);
      await press_keys("p");
      await wait_lines(["o", "five", "three four"]);
    });

    await run_case(`${kind}: o opens a line, typing in its insert lands there, and u takes the typing back`, async () => {
      const page_id = `rich_${kind}_open`;
      await enter(page_id);
      await press_keys("o");
      await wait_label(page_id, "VIM [I]");
      await press_keys("n", "e", "w");
      await wait_lines(["one two", "new", "three four", "five"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await press_keys("u");
      await wait_lines(START);
    });

    await run_case(`${kind}: J joins lines, u and Ctrl+R walk the history`, async () => {
      await enter(`rich_${kind}_join`);
      await press_keys("J");
      await wait_lines(["one two three four", "five"]);
      await press_keys("u");
      await wait_lines(START);
      await press_keys(...CTRL("r"));
      await wait_lines(["one two three four", "five"]);
      await press_keys("u");
      await wait_lines(START);
    });

    await run_case(`${kind}: a typed letter in normal mode lands nothing, and cw changes a word`, async () => {
      const page_id = `rich_${kind}_change`;
      await enter(page_id);
      await press_keys("Z");
      await sleep(200);
      expect((await lines_of()) === JSON.stringify(START), `a key typed: ${await lines_of()}`);
      await press_keys("0", "c", "w");
      await wait_label(page_id, "VIM [I]");
      await press_keys("x", "y");
      await wait_lines(["xy two", "three four", "five"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
    });
  }

  // The `late` stand-in draws an edit in a microtask, as Lexical does, so each command has to be drawn before it is judged and before the next one selects. No case may say a word.
  const toast_of = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent).find(Boolean) ?? ""`);
  const quiet = async (page_id) => {
    await sleep(200);
    expect((await toast_of()) === "" && label_of(page_id) === "VIM [N]", `toast "${await toast_of()}", badge ${label_of(page_id)}`);
  };
  for (const [name, keys, lines] of [
    ["x and dd", ["x", "j", "d", "d"], ["ne two", "five"]],
    ["3J, one command of several cuts,", ["3", "J"], ["one two three four five"]],
    ["yy p and dd p, which put a new row,", ["y", "y", "p", "j", "d", "d", "p"], ["one two", "one two", "five", "three four"]],
  ])
    await run_case(`late: ${name} land in an editor that draws after the edit`, async () => {
      const page_id = `rich_late_${keys.join("")}`;
      await enter(page_id);
      for (const key of keys) await press_keys(key);
      await wait_lines(lines);
      await quiet(page_id);
    });

  for (const [name, keys, typed, lines] of [
    ["cw", ["c", "w"], ["x", "y"], ["xy two", "three four", "five"]],
    ["o", ["o"], ["n", "e", "w"], ["one two", "new", "three four", "five"]],
    ["R", ["R"], ["a", "b", "c", "d"], ["abcdtwo", "three four", "five"]],
  ])
    await run_case(`late: the text typed after ${name} lands, and u and Ctrl+R walk it`, async () => {
      const page_id = `rich_late_${name}`;
      await enter(page_id);
      for (const key of keys) await press_keys(key);
      await wait_label(page_id, name === "R" ? "VIM [R]" : "VIM [I]");
      for (const key of typed) await press_keys(key);
      await wait_lines(lines);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await press_keys("u");
      await wait_lines(START);
      await quiet(page_id);
      await press_keys(...CTRL("r"));
      await wait_lines(lines);
      await quiet(page_id);
    });

  await run_case("late: yy p in an editor that refuses a new row says so and types no part of the put", async () => {
    await enter("rich_late_nobreak");
    await press_keys("y", "y", "p");
    await poll_until("a toast", async () => (await toast_of()) !== "");
    expect((await lines_of()) === JSON.stringify(START), `the text changed: ${await lines_of()}`);
    expect((await toast_of()).includes("did not take"), `toast "${await toast_of()}"`);
  });

  // The last cases of a kind: a line yanked and put, a linewise visual delete over several lines, and an empty line that j and k walk over.
  for (const kind of ["plain", "model"]) {
    await run_case(`${kind}: yy and P put a line above, and V j d deletes two lines`, async () => {
      await enter(`rich_${kind}_lines`);
      await press_keys("j", "y", "y", "k", "P");
      await wait_lines(["three four", ...START]);
      await press_keys("V", "j", "d");
      await wait_lines(["three four", "five"]);
    });

    await run_case(`${kind}: an empty line from O is walked over by j and k`, async () => {
      const page_id = `rich_${kind}_empty`;
      await enter(page_id);
      await press_keys("O");
      await wait_label(page_id, "VIM [I]");
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_lines(["", ...START]);
      await press_keys("j", "0", "x");
      await wait_lines(["", "ne two", ...START.slice(1)]);
      await press_keys("k", "k", "j", "x");
      await wait_lines(["", "e two", "three four", "five"]);
    });
  }

  // Block visual mode (Ctrl-V) in a rich box. The stand-in of the "model" kind has the word "split", so its history makes one entry for each paragraph an edit touches: the undo counts are real, and the rows of one block edit are not merged into one.
  // Ctrl-V first, then the motions that size the block once the mode shows, then the keys of the command.
  const block = async (page_id, motions, ...command) => {
    await press_keys(...CTRL("v"));
    await wait_label(page_id, "VIM [VB]");
    await press_keys(...motions);
    await press_keys(...command);
  };
  const undo_counts = async () => JSON.parse(await in_active_tab(`JSON.stringify([document.body.dataset.undoKeys, document.body.dataset.nativeUndo])`));
  for (const kind of ["plain", "model"]) {
    await run_case(`${kind}: Ctrl-V j d deletes the column in both rows, one native edit for each row, and one u takes both back`, async () => {
      const page_id = `rich_${kind}_split_blockd`;
      await enter(page_id);
      await press_keys("0", "l");
      await block(page_id, ["j"], "d");
      await wait_lines(["oe two", "tree four", "five"]);
      await wait_label(page_id, "VIM [N]");
      await press_keys("u");
      // Each row is its own native entry, so the one u walks two of them.
      await wait_lines(START);
      const counts = await undo_counts();
      expect(counts[0] === (kind === "model" ? "2" : "0") && counts[1] === (kind === "model" ? "0" : "2"), `after one u: ${await lines_of()}, ${counts[0]} undo keys and ${counts[1]} native undos`);
    });

    await run_case(`${kind}: u after a block c takes the delete, the typing and the copy back in one, and Ctrl+R puts them back`, async () => {
      const page_id = `rich_${kind}_split_blockundo`;
      const after = ["oXe two", "tXree four", "five"];
      await enter(page_id);
      await press_keys("0", "l");
      await block(page_id, ["j"], "c");
      await wait_label(page_id, "VIM [I]");
      await wait_lines(["oe two", "tree four", "five"]);
      await press_keys("X");
      await wait_lines(["oXe two", "tree four", "five"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_lines(after);
      await press_keys("u");
      await wait_lines(START);
      await sleep(200);
      expect((await lines_of()) === JSON.stringify(START), `u went past the command: ${await lines_of()}`);
      await press_keys(...CTRL("r"));
      await wait_lines(after);
    });

    await run_case(`${kind}: I types in the first row, Escape copies it into the others and the caret rests at the left column`, async () => {
      const page_id = `rich_${kind}_split_blocki`;
      await enter(page_id);
      await press_keys("0", "l");
      await block(page_id, ["j"], "I");
      await wait_label(page_id, "VIM [I]");
      await press_keys("X");
      await wait_lines(["oXne two", "three four", "five"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_lines(["oXne two", "tXhree four", "five"]);
      await press_keys("x");
      await wait_lines(["one two", "tXhree four", "five"]);
    });

    await run_case(`${kind}: A pads the short row with spaces and $A types at the end of every row`, async () => {
      const page_id = `rich_${kind}_split_blocka`;
      await enter(page_id);
      await press_keys("j", "0", "w");
      await block(page_id, ["j"], "A");
      await wait_label(page_id, "VIM [I]");
      await press_keys("Y");
      await wait_lines(["one two", "three fYour", "five"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_lines(["one two", "three fYour", "five   Y"]);
      await press_keys("g", "g", "0");
      await block(page_id, ["j", "$"], "A");
      await wait_label(page_id, "VIM [I]");
      await press_keys("Z");
      await wait_lines(["one twoZ", "three fYour", "five   Y"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_lines(["one twoZ", "three fYourZ", "five   Y"]);
    });

    await run_case(`${kind}: a block > and < shift the column in every row, and a row too short stays`, async () => {
      const page_id = `rich_${kind}_split_blockshift`;
      await enter(page_id);
      await press_keys("0");
      const step = async (key) => {
        const before = await caret_of();
        await press_keys(key);
        await poll_until(`the caret to move from ${before}`, async () => (await caret_of()) !== before);
      };
      await press_keys(...CTRL("v"));
      await wait_label(page_id, "VIM [VB]");
      await step("j");
      await press_keys(">");
      await wait_lines(["    one two", "    three four", "five"]);
      await wait_label(page_id, "VIM [N]");
      await press_keys(...CTRL("v"));
      await wait_label(page_id, "VIM [VB]");
      await step("j");
      await press_keys("<");
      await wait_lines(["one two", "three four", "five"]);
    });

    await run_case(`${kind}: a block c, r and . change the column in every row`, async () => {
      const page_id = `rich_${kind}_split_blockc`;
      await enter(page_id);
      await press_keys("0");
      await block(page_id, ["j", "l"], "c");
      await wait_label(page_id, "VIM [I]");
      await press_keys("a", "b");
      await wait_lines(["abe two", "ree four", "five"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_lines(["abe two", "abree four", "five"]);
      await press_keys("0");
      await block(page_id, ["j", "l"], "r", "Z");
      await wait_lines(["ZZe two", "ZZree four", "five"]);
      await press_keys("0");
      await block(page_id, ["j"], "d");
      await wait_lines(["Ze two", "Zree four", "five"]);
      await press_keys(".");
      await wait_lines(["e two", "ree four", "five"]);
    });
  }

  // ProseMirror writes the selection back after each selectionchange, so the stand-in of the "pm" word does too.
  for (const id of ["rich_model_pm_blockjk", "rich_plain_pm_blockjk"]) {
    await run_case(`${id}: j and k move the block's caret row, so the block grows and shrinks over rows`, async () => {
      await enter(id);
      await press_keys("0", "l");
      await block(id, ["j", "j", "k"], "d");
      await wait_lines(["oe two", "tree four", "five"]);
    });
  }

  // A line feed in the text of a `break-spaces` host is a line break on screen, so it is a row for j and k.
  await run_case("rich_plain_nl_jk: j and k move between rows that line feeds make in a break-spaces host", async () => {
    await enter("rich_plain_nl_jk");
    await press_keys("0", "l", "j", "x");
    await wait_lines(["one two", "tree four", "five"]);
    await press_keys("k", "x");
    await wait_lines(["oe two", "tree four", "five"]);
  });

  await run_case("plain: a block over rows with a bold run and a chip changes the plain text and keeps both", async () => {
    const page_id = "rich_plain_marks_block";
    await enter(page_id);
    expect((await in_active_tab(`document.body.dataset.marks`)) === JSON.stringify([["two"], 1]), "the fixture has a bold run and a chip");
    await press_keys("0", "l");
    await block(page_id, ["j"], "d");
    await wait_lines(["oe two", "tree Xfour", "five"]);
    await press_keys("0");
    await block(page_id, ["j"], "r", "Q");
    await wait_lines(["Qe two", "Qree Xfour", "five"]);
    const marks = await in_active_tab(`document.body.dataset.marks`);
    expect(marks === JSON.stringify([["two"], 1]), `the bold runs and the chip count are ${marks}`);
  });

  await run_case("plain: J and a visual ~ keep the bold run and the chip of the rows, and one u takes each back", async () => {
    const page_id = "rich_plain_marks_join";
    await enter(page_id);
    const expect_marks = async (bold) => {
      const marks = await in_active_tab(`document.body.dataset.marks`);
      const [bolds, chips] = JSON.parse(marks);
      // The space of a join takes the style of the text before it, as a typed one does.
      expect(bolds.length === 1 && bolds[0].trim() === bold && chips === 1, `the bold runs and the chip count are ${marks}`);
    };
    await press_keys("J");
    await wait_lines(["one two three Xfour", "five"]);
    await expect_marks("two");
    await press_keys("u");
    await wait_lines(["one two", "three Xfour", "five"]);
    await press_keys("j", "V", "~");
    await wait_lines(["one two", "THREE XFOUR", "five"]);
    await expect_marks("two");
    await press_keys("u");
    await wait_lines(["one two", "three Xfour", "five"]);
  });

  await run_case("plain: J refuses to join a heading that holds a chip to a paragraph, which Firefox would drop, and changes nothing", async () => {
    const page_id = "rich_plain_marks_kinds_join";
    await enter(page_id);
    const mark = events.length;
    await press_keys("J");
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === page_id, "the toast of the refused join");
    expect((await lines_of()) === JSON.stringify(["one two", "three Xfour", "five"]), `the lines are ${await lines_of()}`);
    expect((await in_active_tab(`document.body.dataset.marks`)) === JSON.stringify([["two"], 1]), "the chip stayed");
  });

  // Firefox's own delete at the end of a list takes the link and the image of the paragraph after it, and its own join of a paragraph and an item those of the item.
  const rows_of_list = { dd: ["G", "k", "d", "d"], "2dd": ["j", "2", "d", "d"], dj: ["j", "d", "j"], "V d": ["G", "k", "V", "d"], cc: ["G", "k", "c", "c"], J: ["J"], "J out of the list": ["G", "k", "J"] };
  const kept_rows = { dd: [1, 2, 4], "2dd": [1, 4], dj: [1, 4], "V d": [1, 2, 4], cc: [1, 2, 4], J: [1, 2, 3, 4], "J out of the list": [1, 2, 3, 4] };
  for (const [name, keys] of Object.entries(rows_of_list))
    await run_case(`list: ${name} keeps the link and the image of every other row, and one u brings all back`, async () => {
      const page_id = `rich_plain_list_${name.replace(/ /g, "")}`;
      const kept = () => in_active_tab(`document.body.dataset.kept`);
      const ids = (rows) => rows.map((row) => `a${row} i${row}`).join(" ");
      await enter(page_id);
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const before = await html();
      await press_keys(...keys);
      await poll_until(`an edit by ${name}`, async () => (await html()) !== before);
      if (name === "cc") {
        await wait_label(page_id, "VIM [I]");
        await escape();
        await wait_label(page_id, "VIM [N]");
      }
      await sleep(200);
      expect((await kept()) === ids(kept_rows[name]), `kept ${await kept()} in ${await html()}`);
      await press_keys("u");
      await poll_until(`the markup back after ${name}`, async () => (await html()) === before);
    });

  // With the spell checker on, Firefox breaks off its undo of the first Enter of these runs: before the text is back over "xyzw", and right as it shows over "ab". A count takes that Enter as the first step of its second command. It does not do so every time, at worst on about three pages of four, so a case opens pages until one has met the break.
  const RUN = ["3", "R", "a", "-k", "Return", "b", "-k", "Escape"];
  const APPEND = ["A", "a", "-k", "Return", "b", "a", "-k", "Return", "b", "-k", "Escape"];
  for (const [name, row, keys, rows, undo] of [
    ["one u takes back a 3R with an Enter that used up the row xyzw", "xyzw", RUN, ["a", "ba", "ba", "b"], ["u"]],
    ["one u takes back a 3R with an Enter that used up the row ab", "ab", RUN, ["a", "ba", "ba", "b"], ["u"]],
    ["2u over an R with an Enter and an append of rows brings the row xyzw back", "xyzw", ["R", "a", "-k", "Return", "-k", "Escape", ...APPEND], ["a", "yzwa", "ba", "b"], ["2", "u"]],
    ["2u over an Enter typed inside the row ab and an append of rows brings it back", "ab", ["l", "i", "-k", "Return", "-k", "Escape", ...APPEND], ["a", "ba", "ba", "b"], ["2", "u"]],
  ])
    await run_case(`plain: ${name}, and then neither u nor Ctrl+R has anything to take`, async () => {
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const toast = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
      const before = `<p>${row}</p><p>keep <u>me</u></p>`;
      let broken = false;
      for (let round = 1; !broken && round <= 8; round++) {
        const page_id = `rich_plain_used_${row}_${undo.join("")}_${round}`;
        await enter(page_id);
        await in_active_tab(`document.getElementById("box").innerHTML = ${JSON.stringify(before)}; getSelection().collapse(document.querySelector("#box p").firstChild, 0); 0`);
        // A broken-off undo is the one that fires `beforeinput` and no `input`.
        await in_active_tab(`window.eval("window.unfinished_undos = 0; for (const [type, by] of [['beforeinput', 1], ['input', -1]]) document.getElementById('box').addEventListener(type, (event) => event.inputType === 'historyUndo' && (window.unfinished_undos += by))"); 0`);
        await press_keys(...keys);
        await wait_label(page_id, "VIM [N]");
        await wait_lines([...rows, "keep me"]);
        await press_keys(...undo);
        await poll_until("the rows back after u", async () => (await html()) === before).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
        const is_broken = await in_active_tab(`window.eval("window.unfinished_undos > 0")`);
        await press_keys("u");
        await poll_until("Nothing to undo", async () => (await toast()).includes("Nothing to undo")).catch(async (error) => { throw new Error(`${error.message}: toast ${await toast()}, markup ${await html()}`); });
        expect((await html()) === before, `the markup after the last u: ${await html()}`);
        // Where Firefox did not break, Ctrl+R has the run to bring back, as after any undo.
        if (!is_broken) continue;
        broken = true;
        await press_keys(...CTRL("r"));
        await poll_until("Nothing to redo", async () => (await toast()).includes("Nothing to redo")).catch(async (error) => { throw new Error(`${error.message}: toast ${await toast()}, markup ${await html()}`); });
        expect((await html()) === before, `the markup after Ctrl+R: ${await html()}`);
      }
      expect(broken, "Firefox broke off no undo on any of the pages, so the case tested nothing");
    });

  // Here the text that one u types back stands in a paragraph that the box did not have, so the markup is not the one from before and the toast says so. The next u must still not take the broken step again.
  for (const [name, before] of [
    ["above a line break", "xyzw<br>keep <u>me</u>"],
    ["in bold above a line break", "<b>xyzw</b><br>keep <u>me</u>"],
    ["above a paragraph", "xyzw<p>keep <u>me</u></p>"],
  ])
    await run_case(`plain: after u over a used-up row with no paragraph, ${name}, the next u has nothing to undo`, async () => {
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const text = () => in_active_tab(`document.getElementById("box").textContent`);
      const toast = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
      let broken = false;
      for (let round = 1; !broken && round <= 8; round++) {
        const page_id = `rich_plain_bare_${name.replace(/ /g, "")}_${round}`;
        await enter(page_id);
        await in_active_tab(`document.getElementById("box").innerHTML = ${JSON.stringify(before)}; getSelection().collapse(document.createTreeWalker(document.getElementById("box"), 4).nextNode(), 0); 0`);
        await press_keys("3", "R", "a", "-k", "Return", "b", "-k", "Escape");
        await wait_label(page_id, "VIM [N]");
        await poll_until("the run", async () => (await text()) === "ababab" + "keep me").catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
        await press_keys("u");
        await poll_until("the text back after u", async () => (await text()) === "xyzwkeep me").catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
        const shown = await html();
        // Where Firefox did not break, the markup is exact and there is nothing more to see.
        broken = shown !== before;
        await press_keys("u");
        await poll_until("Nothing to undo", async () => (await toast()).includes("Nothing to undo")).catch(async (error) => { throw new Error(`${error.message}: toast ${await toast()}, markup ${await html()}`); });
        expect((await html()) === shown, `the markup after the second u: ${await html()}`);
        await press_keys(...CTRL("r"));
        if (!broken) continue;
        await poll_until("Nothing to redo", async () => (await toast()).includes("Nothing to redo")).catch(async (error) => { throw new Error(`${error.message}: toast ${await toast()}, markup ${await html()}`); });
        expect((await html()) === shown, `the markup after Ctrl+R: ${await html()}`);
      }
      expect(broken, "Firefox broke off no undo on any of the pages, so the case tested nothing");
    });

  await run_case("plain: J over rows of text with line breaks keeps the link and the image between them, and one u and one Ctrl+R walk it", async () => {
    await enter("rich_plain_breaks");
    const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
    const before = await html();
    const link = before.match(/w4.*t4/)[0];
    const joined = async () => (await html()).replace(/<br>$/, "") === `one two three ${link} five six seven`;
    await press_keys("V", "G", "J");
    await poll_until("the joined rows", joined).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
    await press_keys("u");
    await poll_until("the markup back after J", async () => (await html()) === before);
    await press_keys(...CTRL("r"));
    await poll_until("the joined rows after Ctrl+R", joined);
  });

  // Enter in an empty list item leaves the list and adds no row, so the new row has to come some other way, or the typed letters would run as commands.
  for (const [key, rows] of [["o", "<li><br></li><li>dd</li>"], ["O", "<li>dd</li><li><br></li>"], ["cc", "<li>dd</li>"]])
    await run_case(`plain: ${key} in an empty list item opens a row in the list, the typed letters land there, and one u takes it back`, async () => {
      const page_id = `rich_plain_item_${key === "O" ? "above" : key}`;
      await enter(page_id);
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const before = await html();
      await press_keys("j", ...key);
      await wait_label(page_id, "VIM [I]");
      await press_keys("d", "d");
      await poll_until(`the new row of ${key}`, async () => (await html()) === `<ul><li>one</li>${rows}</ul><p>after</p>`);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await press_keys("u");
      await poll_until(`the markup back after ${key}`, async () => (await html()) === before);
    });

  // Firefox itself leaves the emptied list item behind, as a bullet with no row.
  const linked = 'w2 <a href="#" id="a2">l2</a> <img id="i2" alt=""> t2';
  for (const [name, keys, after] of [
    ["J into the list", ["J"], `<p>top one</p><ul><li><p>${linked}</p></li></ul><p>end</p>`],
    ["J of two items", ["j", "J"], `<p>top</p><ul><li><p>one ${linked}</p></li></ul><p>end</p>`],
    ["dd of the last item", ["2", "j", "d", "d"], "<p>top</p><ul><li><p>one</p></li></ul><p>end</p>"],
  ])
    await run_case(`plain: ${name} leaves no empty item, and one u brings all back`, async () => {
      await enter(`rich_plain_inner_${name.replace(/ /g, "")}`);
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const before = await html();
      await press_keys(...keys);
      await poll_until(`the rows after ${name}`, async () => (await html()) === after).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
      await press_keys("u");
      await poll_until(`the markup back after ${name}`, async () => (await html()) === before);
    });

  // A mail editor leaves a padding `<br>` that Firefox made out of the saved text, so the last `<br>` of a quote has to be the one that was there.
  const without_ids = (html) => html.replace(/ id="\w+"/g, "");
  for (const [name, rows, keys, after, seen = (html) => html] of [
    ["2dd over two blank rows below a quote", "blanks", ["3", "j", "2", "d", "d"], (html) => html.replace('<br id="b1"><br id="b2">', "")],
    ["dd on a row with text right below a quote", "answer", ["j", "d", "d"], (html) => html.replace('answer<br id="b1">', "")],
    ["v j j d from a blank row", "blanks", ["3", "j", "v", "j", "j", "d"], (html) => html.replace('<br id="b1"><br id="b2">', "").replace("Body", "ody")],
    // The quote goes whole here, so it has no `<br>` to keep. The second blank row stays.
    ["3dd from the first row of a quote to a blank row", "blanks", ["j", "3", "d", "d"], (html) => without_ids(html).replace(/:<br>.*<br>(?=<span)/, ":</div><br>"), without_ids],
    // Firefox leaves or moves a row when the `<br>` right above one of these goes by itself.
    ["dd on a row with text right above a table", "table", ["j", "d", "d"], (html) => html.replace("text<br>", "")],
    ["dd on a blank row above a block that begins with a blank row", "block", ["j", "d", "d"], (html) => html.replace("</ul><br>", "</ul>")],
  ])
    await run_case(`plain: ${name} leaves the rows around it whole, and one u brings all back`, async () => {
      await enter(`rich_plain_mail_${rows}_${keys.join("")}`);
      const html = async () => seen(await in_active_tab(`document.getElementById("box").innerHTML`));
      const before = await html();
      const wait_html = (what, expected) => poll_until(what, async () => (await html()) === expected).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
      await press_keys(...keys);
      await wait_html(`the rows after ${name}`, after(before));
      await press_keys("u");
      await wait_html(`the markup back after ${name}`, before);
    });

  await run_case("plain: dG that Firefox lands otherwise before a preformatted line feed at the end says so and stays in vim mode", async () => {
    const page_id = "rich_plain_mail_feed";
    await enter(page_id);
    const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
    const before = await html();
    const mark = events.length;
    await press_keys("d", "G");
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === page_id, "the toast of the refused delete");
    expect((await html()) === before && label_of(page_id) === "VIM [N]", `badge ${label_of(page_id)}, markup ${await html()}`);
    // The first toast can still show, and a new text in it reports no event.
    const toast_text = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
    await press_keys(...CTRL("r"));
    await poll_until("the toast of a redo with nothing to redo", async () => (await toast_text()).includes("Nothing to redo"));
    expect((await html()) === before, `Ctrl+R landed the refused delete: ${await html()}`);
  });

  for (const [name, word, leave_and_return] of [
    ["the page's own undo", "undo", async ({ page_id, html, typed, before }) => {
      await press_keys(...CTRL("z"));
      await poll_until("the typed letter gone after Ctrl+Z", async () => (await html()) === before);
      await press_keys(...CTRL("r"));
      await poll_until("the typed letter back after Ctrl+R", async () => (await html()) === typed);
      expect(label_of(page_id) === "VIM [N]", `badge ${label_of(page_id)}`);
    }],
    ["an edit in a textarea", "textarea", async ({ page_id }) => {
      for (const [id, keys] of [["ta", ["x"]], ["box", []]]) {
        await escape();
        await poll_until("vim mode left", async () => label_of(page_id) !== "VIM [N]");
        await in_active_tab(`document.getElementById("ta") ?? document.body.insertAdjacentHTML("beforeend", '<textarea id="ta">abc</textarea>'); document.activeElement.blur(); document.getElementById("${id}").focus(); 0`);
        await wait_label(page_id, "INSERT");
        await press_keys(...ALT("n"));
        await wait_label(page_id, "VIM [N]");
        if (keys.length) {
          await press_keys(...keys);
          await poll_until("the edit in the textarea", async () => (await in_active_tab(`document.getElementById("ta").value`)).length === 2);
        }
      }
    }],
  ])
    await run_case(`plain: Ctrl+R after ${name} does not land a delete that was refused before it`, async () => {
      const page_id = `rich_plain_mail_feed_${word}`;
      await enter(page_id);
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const before = await html();
      await press_keys("A");
      await wait_label(page_id, "VIM [I]");
      await press_keys("z");
      await escape();
      await wait_label(page_id, "VIM [N]");
      const typed = await html();
      const mark = events.length;
      await press_keys("d", "G");
      await wait_event(mark, (event) => event.type === "toast" && event.page_id === page_id, "the toast of the refused delete");
      expect(typed !== before && (await html()) === typed, `the refused delete left ${await html()}`);
      await leave_and_return({ page_id, html, typed, before });
      const toast_text = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
      await press_keys(...CTRL("r"));
      await poll_until("the toast of a redo with nothing to redo", async () => (await toast_text()).includes("Nothing to redo")).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
      expect((await html()) === typed, `Ctrl+R landed the refused delete: ${await html()}`);
    });

  // `yyjVjp` over `two` and `x` is a put that Firefox refuses. Ctrl+Z in an insert then takes the page back past that refusal, and Ctrl+R twice must not land the put.
  await run_case("plain: Ctrl+R twice after a Ctrl+Z inside an insert does not land a put that was refused before it", async () => {
    const page_id = "rich_plain_mail_refused_put";
    await enter(page_id);
    const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
    const start = "<p>one<br>two</p><p>x</p><p>y</p>";
    await in_active_tab(`document.getElementById("box").innerHTML = ${JSON.stringify(start)}; getSelection().collapse(document.getElementById("box").firstChild.firstChild, 0); 0`);
    const wait_html = (what, expected) => poll_until(what, async () => (await html()) === expected).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
    await press_keys("x");
    const typed = "<p>ne<br>two</p><p>x</p><p>y</p>";
    await wait_html("the x on the first row", typed);
    const mark = events.length;
    await press_keys("y", "y", "j", "V", "j", "p");
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === page_id, "the toast of the refused put");
    expect((await html()) === typed, `the refused put left ${await html()}`);
    await press_keys("i");
    await wait_label(page_id, "VIM [I]");
    await press_keys(...CTRL("z"));
    await wait_html("the x taken back by Ctrl+Z", start);
    await escape();
    await wait_label(page_id, "VIM [N]");
    await press_keys(...CTRL("r"));
    await wait_html("the x back after Ctrl+R", typed);
    const toast_text = () => in_active_tab(`[...document.documentElement.children].find((child) => child.style.zIndex === "2147483645")?.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? ""`);
    await press_keys(...CTRL("r"));
    await poll_until("the toast of a redo with nothing to redo", async () => (await toast_text()).includes("Nothing to redo")).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
    expect((await html()) === typed, `Ctrl+R landed the refused put: ${await html()}`);
  });

  // `J` from the blank row of a preformatted block to its last row joins the rows that end the text, which Firefox lands only as two separate edits.
  await run_case("plain: V j j J from the blank row of a trailing pre joins the rows, and one u brings all back", async () => {
    const page_id = "rich_plain_collapse_mail_tail";
    await enter(page_id);
    const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
    const before = await html();
    const mark = events.length;
    await press_keys("g", "g", "2", "j", "V", "j", "j", "J");
    await poll_until("the rows joined", async () => (await html()) === "<p>Intro</p><pre>a\nb</pre>").catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
    expect(!events.slice(mark).some((event) => event.type === "toast" && event.page_id === page_id), "a toast says the edit was refused");
    await press_keys("u");
    await poll_until("the pre back after u", async () => (await html()) === before).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
  });

  // A delete from the last row of a preformatted block into the paragraph below is cut in two as a quote is, and the block keeps its first row.
  await run_case("plain: dj from the last row of a pre into the paragraph below keeps the first row, and one u brings all back", async () => {
    const page_id = "rich_plain_collapse_pre_split";
    await enter(page_id);
    const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
    await in_active_tab(`document.getElementById("box").innerHTML = "<pre>a\\nb</pre><p>c</p><p>d</p>"; getSelection().collapse(document.getElementById("box").querySelector("pre").firstChild, 0); 0`);
    const before = await html();
    await press_keys("j", "d", "j");
    await poll_until("the rows after dj", async () => (await html()) === "<pre>a</pre><p>d</p>").catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
    await press_keys("u");
    await poll_until("the markup back after u", async () => (await html()) === before).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
  });

  // Firefox drops a blank beside a blank typed over the edge of a style run, so the Replace run types it again and counts that edit as a step of the run.
  for (const [name, start, keys, text] of [
    ["R Space Backspace at the end of a bold run", "<p><b>b</b> c</p><p>zz</p>", ["R", "-k", "space", "-k", "BackSpace"], "b cz"],
    ["3l R Space Space Backspace Backspace before a bold run", "<p>a b <b>c</b></p><p>zz</p>", ["3", "l", "R", "-k", "space", "-k", "space", "-k", "BackSpace", "-k", "BackSpace"], "a b cz"],
  ])
    await run_case(`plain: ${name} keeps the text, and one u brings back the text before the run but not the edit before it`, async () => {
      const page_id = `rich_plain_collapse_replace_${keys.length}`;
      await enter(page_id);
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const text_now = () => in_active_tab(`document.getElementById("box").textContent.replace(/\\u00a0/g, " ")`);
      await in_active_tab(`document.getElementById("box").innerHTML = ${JSON.stringify(start)}; getSelection().collapse(document.getElementById("box").querySelector("p").firstChild.firstChild ?? document.getElementById("box").querySelector("p").firstChild, 0); 0`);
      // An edit before the run, so a u that walks one step too far takes it back and shows.
      await press_keys("j", "x", "g", "g");
      await poll_until("the edit before the run", async () => (await html()).endsWith("<p>z</p>")).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
      const before = await html();
      const mark = events.length;
      await press_keys(...keys);
      await press_keys("-k", "Escape");
      await wait_label(page_id, "VIM [N]");
      await poll_until("the text after the run", async () => (await text_now()) === text).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
      expect(!events.slice(mark).some((event) => event.type === "toast" && event.page_id === page_id), "a toast says the edit was refused");
      await press_keys("u");
      await poll_until("the markup back after u", async () => (await html()) === before).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
    });

  // Each case sets its own markup, and the history of the page then holds what the case did alone. `settled` waits past the key, so a walk that goes on is seen.
  async function enter_with(page_id, markup, caret_node) {
    await enter(page_id);
    const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
    const toast = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent ?? "").join("")`);
    const wait_html = (what, test) => poll_until(what, async () => test(await html())).catch(async (error) => { throw new Error(`${error.message}: ${await html()} ${await toast()}`); });
    await in_active_tab(`{ const box = document.getElementById("box"); box.innerHTML = ${JSON.stringify(markup)}; getSelection().collapse(${caret_node}, 0); } 0`);
    const settled = async (keys, expected) => {
      await press_keys(...keys);
      await wait_html(`${JSON.stringify(expected)} after ${keys}`, (now) => now === expected);
      await sleep(150);
      expect((await html()) === expected, `${keys} went on to ${await html()}`);
    };
    // A Replace run: every key of it, then Escape. The markup it made.
    const run = async (keys) => {
      const before = await html();
      await press_keys(...keys);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_html(`a change by ${keys}`, (now) => now !== before);
      return html();
    };
    const bold = async (index) => {
      await in_active_tab(`{ const box = document.getElementById("box"); getSelection().selectAllChildren(box.children[${index}]); document.execCommand("bold"); getSelection().collapse(box.children[${index}].querySelector("b").firstChild, 0); } 0`);
      return html();
    };
    return { settled, run, bold, html, toast };
  }

  // Firefox makes one step of two Enters in a row, and takes more steps than keys for a count over new rows. The text is longer than what the count types: Firefox's own undo damages a row that such a run used up (docs/firefox-behavior.md).
  for (const [name, keys] of [["two Enters", ["R", "a", "-k", "Return", "-k", "Return", "b"]], ["a count over new rows", ["3", "R", "a", "-k", "Return", "b"]]]) {
    await run_case(`plain: u of a Replace run with ${name} takes the run and keeps a bold made just before it, also after Ctrl+R`, async () => {
      const { settled, run, bold } = await enter_with(`rich_plain_replace_bold_${keys.length}_${keys[0]}`, "<p>abc def</p>", "box.firstChild.firstChild");
      const bolded = await bold(0);
      const made = await run(keys);
      for (const _ of [1, 2]) {
        await settled(["u"], bolded);
        await settled(CTRL("r"), made);
      }
    });
  }

  await run_case("plain: u and Ctrl+R of a bold take the bold alone and say nothing", async () => {
    const { settled, bold, toast } = await enter_with("rich_plain_bold", "<p>hello</p>", "box.firstChild.firstChild");
    const made = "<p>ello</p>";
    await settled(["x"], made);
    const bolded = await bold(0);
    for (const _ of [1, 2]) {
      await settled(["u"], made);
      await settled(CTRL("r"), bolded);
    }
    expect(!/Nothing to/.test(await toast()), `a bold was no step: ${await toast()}`);
    await settled(["2", "u"], "<p>hello</p>");
  });

  await run_case("plain: an insert that the focus leaves without Escape is one u when the user comes back", async () => {
    const page_id = "rich_plain_left";
    const { settled } = await enter_with(page_id, "<p>abc def</p>", "box.firstChild.firstChild");
    await in_active_tab(`document.body.insertAdjacentHTML("beforeend", '<input id="aside">'); 0`);
    await settled(["x"], "<p>bc def</p>");
    await press_keys("c", "w");
    await wait_label(page_id, "VIM [I]");
    await settled(["f", "o", "o"], "<p>foo def</p>");
    await in_active_tab(`document.getElementById("aside").focus(); 0`);
    await wait_label(page_id, "INSERT");
    await in_active_tab(`document.getElementById("box").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await settled(["u"], "<p>bc def</p>");
    await settled(["u"], "<p>abc def</p>");
    await settled([...CTRL("r"), ...CTRL("r")], "<p>foo def</p>");
  });

  // A blank typed beside a blank at the edge of a style run takes two steps, and the first one changes no text.
  await run_case("plain: u of a Replace run whose first step changes no text leaves no step of it for the run before", async () => {
    const markup = "<p><b>ab</b> <br>c</p><p>tail</p>";
    const { settled, run } = await enter_with("rich_plain_replace_blank", markup, "box.lastChild.firstChild");
    const older = await run(["R", "q", "r", "s"]);
    await press_keys("k", "k", "$");
    const made = await run(["R", "-k", "space", "-k", "space"]);
    await settled(["u"], older);
    await settled(["u"], markup);
    await settled(CTRL("r"), older);
    await settled(CTRL("r"), made);
  });

  // Firefox keeps one undo history for all contenteditable boxes of a page.
  // Two boxes, and `go` moves to one of them, at the start of its text and in vim mode or in insert mode. `press` checks the markup of both after the keys, and the toast they left.
  async function two_boxes(page_id, first, second) {
    await enter(page_id);
    await in_active_tab(`document.getElementById("box").outerHTML = ${JSON.stringify(["a", "b"].map((id) => `<div id="${id}" contenteditable="true"></div>`).join(""))}; document.getElementById("a").innerHTML = ${JSON.stringify(first)}; document.getElementById("b").innerHTML = ${JSON.stringify(second)}; 0`);
    const read = () => in_active_tab(`JSON.stringify(["a", "b"].map((id) => document.getElementById(id).innerHTML))`).then(JSON.parse);
    const toasts = `[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")).filter(Boolean)`;
    const go = async (id, enters_vim = true) => {
      await in_active_tab(`document.activeElement.blur(); { const box = document.getElementById("${id}"); box.focus(); getSelection().collapse(document.createTreeWalker(box, NodeFilter.SHOW_TEXT).nextNode(), 0); } 0`);
      await wait_label(page_id, "INSERT");
      if (!enters_vim) return;
      await press_keys(...ALT("n"));
      await wait_label(page_id, "VIM [N]");
    };
    const press = async (keys, expected, toast = "") => {
      await in_active_tab(`${toasts}.forEach((toast) => (toast.textContent = "")); 0`);
      await press_keys(...keys);
      const is_done = async () => JSON.stringify(await read()) === JSON.stringify(expected) && (await in_active_tab(`${toasts}.map((toast) => toast.textContent).join("")`)) === toast;
      const wait = () => poll_until(`${JSON.stringify(expected)} and the toast ${JSON.stringify(toast)} after ${keys}`, is_done).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify(await read())}, toast ${await in_active_tab(`${toasts}.map((toast) => toast.textContent).join("")`)}`); });
      await wait();
      await sleep(150);
      await wait();
    };
    return { go, press, read };
  }
  const p = (text) => `<p>${text}</p>`;

  const IN_THE_WAY = "Edits in another box are in the way";

  // Bold makes the first three letters of box b bold. The button is wired in the page's own world: a command of a page script sends no `beforeinput`, while one from a content script does.
  const add_bold_button = () => in_active_tab(`window.eval(${JSON.stringify(`{ const button = document.createElement("button"); button.id = "bold"; button.textContent = "Bold"; document.body.prepend(button); button.addEventListener("mousedown", (event) => event.preventDefault()); button.addEventListener("click", () => { const b = document.getElementById("b"); b.focus(); const text = document.createTreeWalker(b, NodeFilter.SHOW_TEXT).nextNode(); getSelection().setBaseAndExtent(text, 0, text, 3); document.execCommand("bold"); }); }`)}); 0`);
  const BOLD_B = p("<b>uvw</b> xyz");
  // Box a holds `first`, and the one edit so far is the bold of box b.
  async function boxes_after_bold(page_id, first) {
    const boxes = await two_boxes(page_id, first, p("uvw xyz"));
    await add_bold_button();
    await boxes.go("b");
    await click_element(rdp, in_active_tab, "bold", 10, 8);
    await poll_until("the bold", async () => (await boxes.read())[1] === BOLD_B);
    return boxes;
  }

  await run_case("two boxes: after a page button's bold in the other box, clicked with the focus there, clicked with the focus here and pressed by key, u there takes the bold alone and then u here works", async () => {
    const { go, press, read } = await two_boxes("rich_two_boxes_button", p("abc def"), p("uvw xyz"));
    await add_bold_button();
    const changed = p("xy def");
    await go("a");
    await press(["c", "w", "x", "y", "-k", "Escape"], [changed, p("uvw xyz")]);
    const click = () => click_element(rdp, in_active_tab, "bold", 10, 8);
    const key = async () => {
      await in_active_tab(`document.getElementById("bold").focus(); 0`);
      await press_keys("-k", "Return");
    };
    for (const [from, make_bold] of [["b", click], ["a", click], ["b", key]]) {
      await go(from);
      await make_bold();
      await poll_until("the bold", async () => (await read())[1] === BOLD_B);
      await go("b");
      await press(["u"], [changed, p("uvw xyz")]);
      await press(["u"], [changed, p("uvw xyz")], "Nothing to undo");
      await go("a");
      await press(["u"], [p("abc def"), p("uvw xyz")]);
      await press(CTRL("r"), [changed, p("uvw xyz")]);
    }
  });

  await run_case("two boxes: after a page button's bold in the other box, typing with a new row here is all taken back, and u too often here leaves the bold", async () => {
    const { go, press } = await boxes_after_bold("rich_two_boxes_button_below", p("abc"));
    await go("a");
    await press(["i", "h", "-k", "Return", "w", "-k", "Escape"], [p("h") + p("wabc"), BOLD_B]);
    await press(["u"], [p("abc"), BOLD_B]);
    await press(["u"], [p("abc"), BOLD_B], "Nothing to undo");
    await go("b");
    await press(["u"], [p("abc"), p("uvw xyz")]);
  });

  for (const [name, page_id, first, keys, texts] of [
    ["a new row and a Backspace", "cancel", p("abc"), ["i", "-k", "Return", "-k", "BackSpace", "-k", "Escape"], [p("abc"), p("<br>") + p("abc"), p("abc")]],
    ["dd and P", "put_back", p("abc") + p("def"), ["d", "d", "P"], [p("abc") + p("def"), p("def"), p("abc") + p("def")]],
    ["a letter typed wrong and erased, then two rows", "typo_rows", p("abc"), ["i", "h", "-k", "BackSpace", "h", "i", "-k", "Return", "w", "-k", "Escape"], [p("hi") + p("wabc"), p("abc"), p("habc"), p("abc")]],
    ["a letter typed wrong and erased, then a row by o", "typo_open", p("abc"), ["i", "h", "-k", "BackSpace", "-k", "Escape", "o", "y", "-k", "Escape"], [p("abc") + p("y"), p("abc")]],
  ]) {
    await run_case(`two boxes: after a page button's bold in the other box, ${name} here are all taken back, u too often here leaves the bold, and u there takes it`, async () => {
      const { go, press } = await boxes_after_bold(`rich_two_boxes_button_${page_id}`, first);
      await go("a");
      const [typed, ...undone] = texts;
      await press(keys, [typed, BOLD_B]);
      for (const text of undone) await press(["u"], [text, BOLD_B]);
      await press(["u"], [undone.at(-1), BOLD_B], "Nothing to undo");
      await go("b");
      await press(["u"], [undone.at(-1), p("uvw xyz")]);
    });
  }

  for (const closes_first of [true, false]) {
    await run_case(`three boxes: a page's bold in a box that the page closes ${closes_first ? "before" : "after"} a new row and a Backspace here, and u too often here leaves the edit in the other box`, async () => {
      const { go, press } = await two_boxes(`rich_three_boxes_closed_${closes_first ? "first" : "last"}`, p("abc"), p("uvw xyz"));
      const close = () => in_active_tab(`document.getElementById("c").remove(); 0`);
      await in_active_tab(`document.getElementById("b").insertAdjacentHTML("afterend", '<div id="c" contenteditable="true"><p>third</p></div>'); 0`);
      await go("a");
      await press(["x"], [p("bc"), p("uvw xyz")]);
      await go("c");
      await in_active_tab(`window.eval('getSelection().selectAllChildren(document.getElementById("c")); document.execCommand("bold")'); 0`);
      await poll_until("the bold", () => in_active_tab(`!!document.querySelector("#c b")`));
      if (closes_first) await close();
      await go("b");
      await press(["i", "-k", "Return", "-k", "BackSpace", "-k", "Escape"], [p("bc"), p("uvw xyz")]);
      if (!closes_first) {
        await close();
        await go("b");
      }
      await press(["u"], [p("bc"), p("<br>") + p("uvw xyz")]);
      await press(["u"], [p("bc"), p("uvw xyz")]);
      await press(["u"], [p("bc"), p("uvw xyz")], "Nothing to undo");
      await go("a");
      await press(["u"], [p("abc"), p("uvw xyz")]);
    });
  }

  await run_case("two boxes: o after typing here, which Firefox joins to it, leaves the edit in the other box to u there", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_joined_row", p("abc"), p("uvw xyz"));
    await go("b");
    await press(["x"], [p("abc"), p("vw xyz")]);
    await go("a");
    await press(["A", "h", "i", "-k", "Escape", "o", "y", "-k", "Escape"], [p("abchi") + p("y"), p("vw xyz")]);
    await press(["u"], [p("abc"), p("vw xyz")]);
    await press(["u"], [p("abc"), p("vw xyz")], "Nothing to undo");
    await go("b");
    await press(["u"], [p("abc"), p("uvw xyz")]);
  });

  await run_case("two boxes: after a page button's bold in the other box, a letter and a Backspace here, u twice here leaves u there free to take the bold", async () => {
    const { go, press } = await boxes_after_bold("rich_two_boxes_button_typo", p("abc"));
    await go("a");
    await press(["i", "h", "-k", "BackSpace", "-k", "Escape"], [p("abc"), BOLD_B]);
    await press(["u"], [p("habc"), BOLD_B]);
    await press(["u"], [p("abc"), BOLD_B]);
    await go("b");
    await press(["u"], [p("abc"), p("uvw xyz")]);
  });

  await run_case("two boxes: in the one box that was edited, u reaches a page button's bold under a letter and a Backspace", async () => {
    const { go, press } = await boxes_after_bold("rich_two_boxes_button_own_typo", p("abc"));
    await go("b");
    await press(["i", "h", "-k", "BackSpace", "-k", "Escape"], [p("abc"), BOLD_B]);
    await press(["u"], [p("abc"), p("<b>huvw</b> xyz")]);
    await press(["u"], [p("abc"), BOLD_B]);
    await press(["u"], [p("abc"), p("uvw xyz")]);
  });

  // The text of the other box after the edit and after each `u` there.
  for (const [name, edit, texts] of [
    ["vim commands", ["x", "x", "x"], [p("xyz"), p("wxyz"), p("vwxyz"), p("uvwxyz")]],
    ["a vim change", ["c", "w", "n", "-k", "Escape"], [p("n"), p("uvwxyz")]],
    ["typing in insert mode", ["n", "e", "w"], [p("newuvwxyz"), p("uvwxyz")]],
    ["text typed by the page", [], [p("newuvwxyz"), p("uvwxyz")]],
    ["a bold by the page", [], ["<p><b>uvwxyz</b></p>", p("uvwxyz")]],
  ])
    await run_case(`two boxes: after ${name} in the other box, u here refuses until those edits are undone there, and then takes the whole command`, async () => {
      const { go, press } = await two_boxes(`rich_two_boxes_${name.replaceAll(" ", "_")}`, p("abc def"), p("uvwxyz"));
      const changed = p("xy def");
      await go("a");
      await press(["c", "w", "x", "y", "-k", "Escape"], [changed, p("uvwxyz")]);
      await go("b", name.includes("vim"));
      // The commands of a page script, as a toolbar gives them. Firefox binds no key to bold here.
      if (name === "text typed by the page") await in_active_tab(`document.execCommand("insertText", false, "new"); 0`);
      if (name === "a bold by the page") await in_active_tab(`getSelection().selectAllChildren(document.getElementById("b").firstChild); document.execCommand("bold"); 0`);
      await press(edit, [changed, texts[0]]);
      await go("a");
      await press(["u"], [changed, texts[0]], IN_THE_WAY);
      await press(["3", "u"], [changed, texts[0]], IN_THE_WAY);
      await go("b");
      for (const text of texts.slice(1)) await press(["u"], [changed, text]);
      await press(["u"], [changed, p("uvwxyz")], "Nothing to undo");
      await go("a");
      await press(["u"], [p("abc def"), p("uvwxyz")]);
      await press(CTRL("r"), [changed, p("uvwxyz")]);
      await press(CTRL("r"), [changed, p("uvwxyz")], "Nothing to redo");
      await press(["u"], [p("abc def"), p("uvwxyz")]);
      await go("b");
      await press(CTRL("r"), [p("abc def"), p("uvwxyz")], IN_THE_WAY);
    });

  // Firefox makes one step of some of these edits, such as an x and the Backspace after it. Each ends in an insert.
  const [BACKSPACE, DELETE, ENTER, ESCAPE] = [["-k", "BackSpace"], ["-k", "Delete"], ["-k", "Return"], ["-k", "Escape"]];
  for (const [name, keys] of [
    ["x and Backspace", ["w", "x", "i", ...BACKSPACE]],
    ["x and Delete", ["w", "x", "i", ...DELETE, ...DELETE]],
    ["cw and Backspace", ["w", "c", "w", ...BACKSPACE]],
    ["cw, Backspace and typing", ["w", "c", "w", ...BACKSPACE, "n", "e", "w"]],
    ["dw and Ctrl+Backspace", ["w", "d", "w", "i", "-M", "ctrl", "-k", "BackSpace", "-m", "ctrl"]],
    ["dw and Ctrl+Delete", ["w", "d", "w", "i", "-M", "ctrl", "-k", "Delete", "-m", "ctrl"]],
    ["typing, Backspace and Delete", ["i", "a", "b", ...BACKSPACE, ...DELETE]],
    ["r and Backspace", ["w", "r", "z", "a", ...BACKSPACE, ...BACKSPACE]],
    ["r and typing", ["w", "r", "z", "a", "n", "e"]],
    ["a put and typing", ["y", "w", "P", "a", "n", "e", ...BACKSPACE]],
    ["Enter and Backspace", ["w", "i", ...ENTER, ...BACKSPACE, "n"]],
    ["o and Enter", ["o", ...ENTER, "n", ...BACKSPACE, ...BACKSPACE]],
    ["an x after a Backspace", ["w", "i", ...BACKSPACE, ...ESCAPE, "x", "i"]],
  ])
    await run_case(`two boxes: ${name} in the other box, undone there, leave nothing in the way of u here, and u too often there takes no step of this box`, async () => {
      const { go, press, read } = await two_boxes(`rich_two_boxes_joined_${name.replace(/\W/g, "_")}`, p("abc def"), p("one uvw xyz"));
      await go("a");
      await press(["c", "w", "x", "y", ...ESCAPE], [p("xy def"), p("one uvw xyz")]);
      await go("b");
      await press_keys(...keys, ...ESCAPE);
      await poll_until("a change", async () => (await read())[1] !== p("one uvw xyz"));
      await sleep(200);
      for (let presses = 0; (await read())[1] !== p("one uvw xyz"); presses++) {
        expect(presses < 8, `the text is not back: ${await read()}`);
        await press_keys("u");
        await sleep(150);
      }
      await press(["u"], [p("xy def"), p("one uvw xyz")], "Nothing to undo");
      await go("a");
      await press(["u"], [p("abc def"), p("one uvw xyz")]);
    });

  await run_case("two boxes: a page that draws a placeholder with a class leaves nothing in the way once the other box is empty again", async () => {
    const empty = '<p class="is-empty"><br></p>';
    const { go, press } = await two_boxes("rich_two_boxes_placeholder", p("abc def"), empty);
    await in_active_tab(`document.getElementById("b").addEventListener("input", (event) => { const row = event.currentTarget.firstElementChild; if (row.textContent) row.removeAttribute("class"); else row.className = "is-empty"; }); 0`);
    await go("a");
    await press(["c", "w", "x", "y", ...ESCAPE], [p("xy def"), empty]);
    await in_active_tab(`document.activeElement.blur(); { const box = document.getElementById("b"); box.focus(); getSelection().collapse(box.firstChild, 0); } 0`);
    await press_keys(...ALT("n"));
    await press(["i", "h", "i", ...ESCAPE], [p("xy def"), p("hi")]);
    await press(["u"], [p("xy def"), empty]);
    await press(["u"], [p("xy def"), empty], "Nothing to undo");
    await go("a");
    await press(["u"], [p("abc def"), empty]);
  });

  await run_case("two boxes: an attribute that the page leaves behind at each edit is not in the way of u here, but an alignment is", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_attribute", p("abc def"), p("uvwxyz"));
    await in_active_tab(`document.getElementById("b").addEventListener("input", (event) => (event.currentTarget.firstElementChild.dataset.seen = "1")); 0`);
    const seen = (text, format = "") => `<p data-seen="1"${format}>${text}</p>`;
    const centered = ' align="center"';
    await go("a");
    await press(["c", "w", "x", "y", ...ESCAPE], [p("xy def"), p("uvwxyz")]);
    await go("b");
    await press(["x"], [p("xy def"), seen("vwxyz")]);
    await press(["u"], [p("xy def"), seen("uvwxyz")]);
    await press(["u"], [p("xy def"), seen("uvwxyz")], "Nothing to undo");
    await go("a");
    await press(["u"], [p("abc def"), seen("uvwxyz")]);
    await press(CTRL("r"), [p("xy def"), seen("uvwxyz")]);
    await go("b");
    await press(["x"], [p("xy def"), seen("vwxyz")]);
    await in_active_tab(`document.execCommand("justifyCenter"); 0`);
    await press(["x"], [p("xy def"), seen("wxyz", centered)]);
    await press(["u"], [p("xy def"), seen("vwxyz", centered)]);
    await press(["u"], [p("xy def"), seen("vwxyz")]);
    await go("a");
    await press(["u"], [p("xy def"), seen("vwxyz")], IN_THE_WAY);
    await go("b");
    await press(["u"], [p("xy def"), seen("uvwxyz")]);
    await go("a");
    await press(["u"], [p("abc def"), seen("uvwxyz")]);
  });

  await run_case("two boxes: a word pasted over the same word with another class stays in the way of u here once the typing after it is undone", async () => {
    const word = (name) => `<p><span class="${name}">uvw</span>-xyz</p>`;
    const { go, press } = await two_boxes("rich_two_boxes_pasted_class", word("bold"), word("thin"));
    // The box already showed INSERT, so nothing tells when the focus has moved. A Ctrl key that comes too early goes nowhere.
    const select_word = async () => {
      await in_active_tab(`{ const text = document.activeElement.querySelector("span").firstChild; getSelection().setBaseAndExtent(text, 0, text, 3); } 0`);
      await sleep(300);
    };
    const cut = word("bold").replace("uvw", "vw");
    await go("a", false);
    await in_active_tab(`document.addEventListener("copy", () => (document.body.dataset.copied = "1"), { once: true }); 0`);
    await select_word();
    await press_keys(...CTRL("c"));
    await poll_until("the copy", () => in_active_tab(`!!document.body.dataset.copied`));
    await go("a");
    await press(["x"], [cut, word("thin")]);
    await go("b", false);
    await select_word();
    await press(CTRL("v"), [cut, word("bold")]);
    await in_active_tab(`getSelection().collapse(document.activeElement.querySelector("p").lastChild, 4); 0`);
    await press(["n"], [cut, word("bold").replace("xyz", "xyzn")]);
    await press(CTRL("z"), [cut, word("bold")]);
    await go("a");
    await press(["u"], [cut, word("bold")], IN_THE_WAY);
    await go("b");
    await press(["u"], [cut, word("thin")]);
    await go("a");
    await press(["u"], [word("bold"), word("thin")]);
  });

  await run_case("two boxes: a row deleted and one put back with the same text and another class stay in the way of u here once the new rows after them are undone", async () => {
    const rows = (...classes) => classes.map((name) => `<p class="${name}">x</p>`).join("") + '<p class="last">y</p>';
    const { go, press } = await two_boxes("rich_two_boxes_row_class", p("abc"), rows("thick", "thin"));
    const put = rows("thin", "thin");
    const [above, below] = ['<p class="thin"><br></p>', '<p class="last"><br></p>'];
    await go("a");
    await press(["x"], [p("bc"), rows("thick", "thin")]);
    await go("b");
    await press(["d", "d"], [p("bc"), rows("thin")]);
    await press(["p"], [p("bc"), put]);
    await press(["k", "i", ...ENTER, ...ESCAPE], [p("bc"), above + put]);
    await press(["G", "A", ...ENTER, ...ESCAPE], [p("bc"), above + put + below]);
    await press(["u"], [p("bc"), above + put]);
    await press(["u"], [p("bc"), put]);
    await go("a");
    await press(["u"], [p("bc"), put], IN_THE_WAY);
    await go("b");
    await press(["2", "u"], [p("bc"), rows("thick", "thin")]);
    await go("a");
    await press(["u"], [p("abc"), rows("thick", "thin")]);
  });

  await run_case("plain: Ctrl+R after a refused put brings back a bold that the page made and u took, and never the put", async () => {
    const rows = (first) => `<p>${first}<br>two</p><p>x</p><p>y</p>`;
    const { go, press } = await two_boxes("rich_refused_then_bold", rows("one"), p("other"));
    await go("a");
    await press(["x"], [rows("ne"), p("other")]);
    await press(["y", "y", "j", "V", "j", "p"], [rows("ne"), p("other")], "The field changed the edit");
    await press(CTRL("r"), [rows("ne"), p("other")], "Nothing to redo");
    await in_active_tab(`{ const text = document.querySelector("#a p").firstChild; getSelection().setBaseAndExtent(text, 0, text, 2); document.execCommand("bold"); getSelection().collapse(document.querySelector("#a b").firstChild, 0); } 0`);
    await press(["u"], [rows("ne"), p("other")]);
    await press(CTRL("r"), [rows("<b>ne</b>"), p("other")]);
    await press(CTRL("r"), [rows("<b>ne</b>"), p("other")], "Nothing to redo");
    await press(["2", "u"], [rows("one"), p("other")]);
  });

  for (const [name, script, other] of [
    ["clears", `document.getElementById("b").innerHTML = "<p><br></p>"`, "<p><br></p>"],
    ["replaces", `{ const box = document.getElementById("b"); box.replaceWith(box.cloneNode(true)); }`, p("newuvwxyz")],
    // An empty box stands in, so the case can still read one.
    ["removes", `{ const box = document.getElementById("b"); const stand_in = document.createElement("div"); stand_in.id = "b"; box.replaceWith(stand_in); }`, ""],
  ])
    await run_case(`two boxes: after the page ${name} the box that was typed in, one u here takes the whole command, and Ctrl+R brings it back`, async () => {
      const { go, press } = await two_boxes(`rich_two_boxes_${name}`, p("abc def"), p("uvwxyz"));
      await go("a");
      await press(["c", "w", "x", "y", "-k", "Escape"], [p("xy def"), p("uvwxyz")]);
      await go("b", false);
      await press(["n", "e", "w"], [p("xy def"), p("newuvwxyz")]);
      await in_active_tab(`${script}; 0`);
      await go("a");
      await press(["u"], [p("abc def"), other]);
      await press(CTRL("r"), [p("xy def"), other]);
    });

  await run_case("two boxes: a box typed in again after the page cleared it takes back only the new text, and u too often there leaves the other box alone", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_sent_twice", p("abc def"), p("uvwxyz"));
    await go("a");
    await press(["c", "w", "x", "y", "-k", "Escape"], [p("xy def"), p("uvwxyz")]);
    await go("b", false);
    await press(["n", "e", "w"], [p("xy def"), p("newuvwxyz")]);
    await in_active_tab(`document.getElementById("b").innerHTML = "<p>hi</p>"; 0`);
    await go("b", false);
    await press(["m", "s", "g"], [p("xy def"), p("msghi")]);
    await go("b");
    await press(["u"], [p("xy def"), p("hi")]);
    await press(["u"], [p("xy def"), p("hi")], "Nothing to undo");
    await press(["u"], [p("xy def"), p("hi")], "Nothing to undo");
    await go("a");
    await press(["u"], [p("abc def"), p("hi")]);
  });

  // In the other box an x, its letter typed back and an x again: the first u there shows the text from before all three.
  await run_case("two boxes: edits here, there and here again go back and come back in order, also where the other box looks restored too early", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_order", p("abcdef"), p("uvwxyz"));
    await go("a");
    await press(["x"], [p("bcdef"), p("uvwxyz")]);
    await go("b");
    await press(["x"], [p("bcdef"), p("vwxyz")]);
    await press(["i", "u", "-k", "Escape"], [p("bcdef"), p("uvwxyz")]);
    await press(["x"], [p("bcdef"), p("vwxyz")]);
    await go("a");
    await press(["x"], [p("cdef"), p("vwxyz")]);
    await press(["5", "u"], [p("bcdef"), p("vwxyz")], IN_THE_WAY);
    await go("b");
    await press(["u"], [p("bcdef"), p("uvwxyz")]);
    await go("a");
    await press(["u"], [p("bcdef"), p("uvwxyz")], IN_THE_WAY);
    await go("b");
    await press(["2", "u"], [p("bcdef"), p("uvwxyz")]);
    await go("a");
    await press(["u"], [p("abcdef"), p("uvwxyz")]);
    await press(["5", ...CTRL("r")], [p("bcdef"), p("uvwxyz")], IN_THE_WAY);
    await go("b");
    await press(CTRL("r"), [p("bcdef"), p("vwxyz")]);
    await go("a");
    await press(CTRL("r"), [p("bcdef"), p("vwxyz")], IN_THE_WAY);
    await go("b");
    await press(["2", ...CTRL("r")], [p("bcdef"), p("vwxyz")]);
    await go("a");
    await press(CTRL("r"), [p("cdef"), p("vwxyz")]);
  });

  await run_case("two boxes: a page that moves the focus at each undo gets no step of the other box taken", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_moves", p("abcdef"), p("uvwxyz"));
    await go("b");
    await press(["x"], [p("abcdef"), p("vwxyz")]);
    await go("a");
    await press(["x", "x"], [p("cdef"), p("vwxyz")]);
    await in_active_tab(`document.addEventListener("input", (event) => { if (event.inputType === "historyUndo") document.getElementById("b").focus(); }); 0`);
    await press(["2", "u"], [p("bcdef"), p("vwxyz")], "The focus left the field during the undo");
    await go("b");
    await press(["u"], [p("bcdef"), p("vwxyz")], IN_THE_WAY);
  });

  // The rows of RUN above. Over "ab" the text is right as Firefox breaks off, so nothing is typed on top of the broken step.
  for (const row of ["xyzw", "ab"])
    await run_case(`two boxes: after an undo that Firefox broke off over the row ${row}, u in the other box doubles no text`, async () => {
      const before = `<p>${row}</p><p>keep <u>me</u></p>`;
      let broken = false;
      for (let round = 1; !broken && round <= 8; round++) {
        const { go, press } = await two_boxes(`rich_two_boxes_broken_${row}_${round}`, before, p("uvwxyz"));
        await in_active_tab(`window.eval("window.unfinished_undos = 0; for (const [type, by] of [['beforeinput', 1], ['input', -1]]) document.getElementById('a').addEventListener(type, (event) => event.inputType === 'historyUndo' && (window.unfinished_undos += by))"); 0`);
        await go("b");
        await press(["x"], [before, p("vwxyz")]);
        await go("a");
        await press(RUN, ["<p>a</p><p>ba</p><p>ba</p><p>b</p><p>keep <u>me</u></p>", p("vwxyz")]);
        await press(["u"], [before, p("vwxyz")]);
        broken = await in_active_tab(`window.eval("window.unfinished_undos > 0")`);
        if (!broken) continue;
        await go("b");
        await press(["u"], [before, p("vwxyz")], IN_THE_WAY);
        await press(["x"], [before, p("wxyz")]);
        await press(["u"], [before, p("vwxyz")]);
        await press(["u"], [before, p("vwxyz")], IN_THE_WAY);
        await press(["u"], [before, p("vwxyz")], IN_THE_WAY);
      }
      expect(broken, "Firefox broke off no undo on any of the pages, so the case tested nothing");
    });

  await run_case("two boxes: a box that only had the focus takes no command away, and a command made after the edits elsewhere is one u", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_focus", p("abc def"), p("uvwxyz"));
    await go("a");
    await press(["c", "w", "x", "y", "-k", "Escape"], [p("xy def"), p("uvwxyz")]);
    await go("b");
    await press(["l", "v", "-k", "Escape"], [p("xy def"), p("uvwxyz")]);
    await go("a");
    await press(["u"], [p("abc def"), p("uvwxyz")]);
    await press(CTRL("r"), [p("xy def"), p("uvwxyz")]);
    await go("b");
    await press(["x"], [p("xy def"), p("vwxyz")]);
    await go("a");
    await press(["c", "w", "n", "-k", "Escape"], [p("n def"), p("vwxyz")]);
    await press(["u"], [p("xy def"), p("vwxyz")]);
    await press(["u"], [p("xy def"), p("vwxyz")], IN_THE_WAY);
  });

  await run_case("two boxes: input events that a page script sends are no edits, and u still takes the whole command", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_sent", p("abc def"), p("uvwxyz"));
    // To the other box and to a child of this one, after each real event, so also in the middle of a walk.
    await in_active_tab(`document.addEventListener("input", (event) => { if (event.isTrusted) for (const target of [document.getElementById("b"), document.getElementById("a").firstChild]) target.dispatchEvent(new InputEvent("input", { bubbles: true })); }); 0`);
    await go("a");
    await press(["c", "w", "x", "y", "-k", "Escape"], [p("xy def"), p("uvwxyz")]);
    await press(["u"], [p("abc def"), p("uvwxyz")]);
    await press(CTRL("r"), [p("xy def"), p("uvwxyz")]);
  });

  await run_case("two boxes: after a u that typing in the other box stopped, the next insert types in the box with the focus", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_caret", p("abc def"), p("uvwxyz"));
    await go("a");
    await press(["c", "w", "x", "y", "-k", "Escape"], [p("xy def"), p("uvwxyz")]);
    await go("b", false);
    await press(["n", "e", "w"], [p("xy def"), p("newuvwxyz")]);
    await go("a");
    await press(["u"], [p("xy def"), p("newuvwxyz")], IN_THE_WAY);
    await press(["i", "Z", "-k", "Escape"], [p("Zxy def"), p("newuvwxyz")]);
  });

  // An editor that undoes with a history of its own leaves what was typed there in the shared one for good. The class is what vim mode knows such an editor by. The focus ends in the first box.
  async function beside_editor(page_id, first, commands) {
    const boxes = await two_boxes(page_id, first, p("uvwxyz"));
    await in_active_tab(`document.getElementById("b").className = "ProseMirror"; 0`);
    await boxes.go("a");
    let changed = first;
    for (const [keys, markup] of commands) await boxes.press(keys, [(changed = markup), p("uvwxyz")]);
    await boxes.go("b", false);
    await boxes.press(["n", "e", "w"], [changed, p("newuvwxyz")]);
    await boxes.go("a");
    return { ...boxes, press_a: (keys, markup, toast) => boxes.press(keys, [markup, p("newuvwxyz")], toast) };
  }
  const NOT_POSSIBLE = "Not possible after the edits in another box";

  await run_case("two boxes: after typing in an editor with a history of its own, u here types each older text back, Ctrl+R the newer one, and the editor keeps its text", async () => {
    const [first, changed, last] = [p("abc def") + p("row"), p("xy def") + p("row"), p("xy def")];
    const { press_a } = await beside_editor("rich_beside_editor", first, [[["c", "w", "x", "y", ...ESCAPE], changed], [["j", "d", "d"], last]]);
    await press_a(["u"], changed);
    await press_a(["u"], first);
    await press_a(["u"], first, "Nothing to undo");
    await press_a(["2", ...CTRL("r")], last);
    await press_a(CTRL("r"), last, "Nothing to redo");
    await press_a(["0", "x"], p("y def"));
    await press_a(["3", "u"], first);
    await press_a(CTRL("r"), changed);
    await press_a(["0", "x"], p("y def") + p("row"));
    await press_a(CTRL("r"), p("y def") + p("row"), "Nothing to redo");
    await press_a(["2", "u"], first);
  });

  await run_case("two boxes: beside such an editor, a u that would lose a bold word changes nothing, and gives it back once the editor has drawn its text again", async () => {
    const [first, changed] = ["<p>abc <b>def</b> ghi</p>", "<p>abc ghi</p>"];
    const { press_a, press } = await beside_editor("rich_beside_editor_bold", first, [[["w", "d", "w"], changed]]);
    await press_a(["u"], changed, NOT_POSSIBLE);
    await press_a(["u"], changed, NOT_POSSIBLE);
    await press_a(CTRL("r"), changed, "Nothing to redo");
    await in_active_tab(`document.getElementById("b").innerHTML = "<p><br></p>"; 0`);
    await press(["u"], [first, "<p><br></p>"]);
  });

  for (const [name, script] of [
    ["cancels new rows", `document.getElementById("a").addEventListener("beforeinput", (event) => { if (event.inputType === "insertParagraph") event.preventDefault(); })`],
    ["moves the focus to that editor at each input event", `document.getElementById("a").addEventListener("input", () => document.getElementById("b").focus())`],
  ])
    await run_case(`two boxes: beside such an editor, a page that ${name} gets the box back as it was after u, and no text goes into the editor`, async () => {
      const { press_a, go } = await beside_editor(`rich_beside_editor_${name.split(" ")[0]}`, p("one") + p("two") + p("three"), [[["j", "d", "j"], p("one")]]);
      await in_active_tab(`${script}; 0`);
      for (const _ of [1, 2]) {
        await press_a(["u"], p("one"), NOT_POSSIBLE);
        await go("a");
      }
    });

  // Firefox makes one undo step of the blank rows, and the mark keeps the box from looking restored.
  await run_case("two boxes: beside such an editor, a refused u over blank rows takes back none of the editor's text, also where the page leaves a mark in the box", async () => {
    const { press_a } = await beside_editor("rich_beside_editor_blank", p("one") + p("<br>").repeat(4) + p("two"), [[["j", "d", "G"], p("one")]]);
    await in_active_tab(`document.getElementById("a").addEventListener("input", (event) => { if (event.inputType === "insertText" && !document.querySelector("#a i")) document.getElementById("a").append(document.createElement("i")); }); 0`);
    await press_a(["u"], `${p("one")}<i></i>`, "The text changed");
  });

  await run_case("two boxes: beside such an editor, a page that moves the focus into a field inside this box gets no text there", async () => {
    const field = p('<input id="inner">');
    const { press_a } = await beside_editor("rich_beside_editor_field", `<p>one<br>two</p>${field}`, [[["j", "c", "c", "x", ...ESCAPE], `<p>one<br>x</p>${field}`]]);
    await in_active_tab(`document.getElementById("a").addEventListener("input", (event) => { if (event.target.id === "a") document.getElementById("inner").focus(); }); 0`);
    await press_a(["u"], `<p>one<br>x</p>${field}`, NOT_POSSIBLE);
    expect((await in_active_tab(`document.getElementById("inner").value`)) === "", "the field took the text");
  });

  await run_case("two boxes: beside such an editor, Ctrl+R after a refused u still brings the newest command back", async () => {
    const { press_a } = await beside_editor("rich_beside_editor_redo", '<p>one</p><p class="k">two</p>', [[["j", "d", "d"], p("one")]]);
    await press_a(["0", "x"], p("ne"));
    await press_a(["u"], p("one"));
    await press_a(["u"], p("one"), NOT_POSSIBLE);
    await press_a(CTRL("r"), p("ne"));
  });

  await run_case("two boxes: beside such an editor, a third box goes back too, below the text that u typed here", async () => {
    const page_id = "rich_beside_editor_third";
    const { press_a, press, go } = await two_boxes(page_id, p("abc"), p("uvwxyz")).then(async (boxes) => {
      await in_active_tab(`{ const box = document.createElement("div"); box.id = "c"; box.contentEditable = "true"; box.innerHTML = "<p>123</p>"; document.body.append(box); document.getElementById("b").className = "ProseMirror"; } 0`);
      return { ...boxes, press_a: (keys, markup) => boxes.press(keys, [markup, p("newuvwxyz")]) };
    });
    const wait_third = (text) => poll_until(`${text} in the third box`, async () => (await in_active_tab(`document.getElementById("c").textContent`)) === text);
    await go("c");
    await press_keys("x");
    await wait_third("23");
    await go("a");
    await press(["x"], [p("bc"), p("uvwxyz")]);
    await go("b", false);
    await press(["n", "e", "w"], [p("bc"), p("newuvwxyz")]);
    await go("a");
    await press_a(["u"], p("abc"));
    await go("c");
    await press_a(["u"], p("abc"));
    await wait_third("123");
    await go("a");
    await press_a(CTRL("r"), p("bc"));
    await wait_third("123");
  });

  await run_case("two boxes: typing in a textarea inside another box is no edit of the shared history, and u still takes the whole command", async () => {
    const page = "rich_two_boxes_textarea";
    const second = '<p>uvwxyz</p><textarea id="inner"></textarea>';
    const { go, press } = await two_boxes(page, p("abc def"), second);
    await go("a");
    await press(["c", "w", "x", "y", "-k", "Escape"], [p("xy def"), second]);
    await in_active_tab(`document.activeElement.blur(); document.getElementById("inner").focus(); 0`);
    await wait_label(page, "INSERT");
    await press_keys("n", "e", "w");
    await poll_until("the text in the textarea", () => in_active_tab(`document.getElementById("inner").value === "new"`));
    await go("a");
    await press(["u"], [p("abc def"), second]);
    await press(CTRL("r"), [p("xy def"), second]);
  });

  await run_case("two boxes: a Replace run in one takes nothing of a run that the other had open", async () => {
    const { go, press } = await two_boxes("rich_two_boxes_replace", p("abcd"), p("wxyz"));
    await go("b");
    await press(["x"], [p("abcd"), p("xyz")]);
    await go("a");
    await press(["R", "Q"], [p("Qbcd"), p("xyz")]);
    await go("b");
    await press(["R", "Z", "-k", "Escape"], [p("Qbcd"), p("Zyz")]);
    await press(["u"], [p("Qbcd"), p("xyz")]);
    await press(["u"], [p("Qbcd"), p("xyz")], IN_THE_WAY);
    await go("a");
    await press(["u"], [p("abcd"), p("xyz")]);
    await go("b");
    await press(["u"], [p("abcd"), p("wxyz")]);
  });

  // The caret is the node of the selection and the offset in it.
  for (const [name, rows, keys, after, caret] of [
    ["Vrx on the last row", "last", ["G", "V", "r", "x"], "one<br>xxx", "xxx:0"],
    ["VU on the last row", "last", ["G", "V", "U"], "one<br>TWO", "TWO:0"],
    ["Vrx on the last row below a blank one", "gap", ["G", "V", "r", "x"], "one<br><br>xxx", "xxx:0"],
    ["yy G V p over the last row", "last", ["y", "y", "G", "V", "p"], "one<br>one", "one:0"],
    ["Vrx on a paragraph that is a link", "link", ["G", "V", "r", "x"], '<p>one</p><p><a href="#" id="a1">xxx</a></p>', "xxx:0"],
    ["Vrx on a last row that is a link with a break after it", "ended", ["G", "V", "r", "x"], 'one<br><a href="#" id="a1">xxx</a><br>', "xxx:0"],
    ["VU on a link with a break after it above a signature", "above", ["j", "V", "U"], 'one<br><a href="#" id="a1">TWO</a><br><div>-- <br>me</div>', "TWO:0"],
    ["yy j V j p over rows of two paragraphs", "span", ["y", "y", "j", "V", "j", "p"], "<p>one<br>one<br>y</p>", "one:0"],
  ])
    await run_case(`plain: ${name} keeps the row apart, and u and Ctrl+R walk it with the typing before it`, async () => {
      await enter(`rich_plain_mail_${rows}_${keys.join("")}`);
      const seen = () => in_active_tab(`((s) => document.getElementById("box").innerHTML + " @ " + s.focusNode.textContent + ":" + s.focusOffset + (s.isCollapsed ? "" : " selected"))(getSelection())`);
      const wait_seen = (what, expected) => poll_until(what, async () => (await seen()) === expected).catch(async (error) => { throw new Error(`${error.message}: ${await seen()} in place of ${expected}`); });
      const html = () => in_active_tab(`document.getElementById("box").innerHTML`);
      const before = await html();
      await press_keys("x");
      const typed = before.replace("one", "ne");
      await wait_seen("the x on the first row", `${typed} @ ne:0`);
      const landed = after.replace(/^((?:<p>)?)one/, "$1ne").replace(/<br>one(?=$|<br>y)/, "<br>ne");
      const at = caret.replace("one", "ne");
      await press_keys(...keys);
      await wait_seen(`the row after ${name}`, `${landed} @ ${at}`);
      await press_keys("u");
      await wait_seen("the row back after u", `${typed} @ two:0`);
      await press_keys("u");
      await poll_until("the first row back after the second u", async () => (await html()) === before);
      await press_keys(...CTRL("r"));
      await poll_until("the x again after Ctrl+R", async () => (await html()) === typed);
      await press_keys(...CTRL("r"));
      // Firefox leaves the caret after the text a redo brings back, and normal mode steps back onto its last character.
      const row = at.split(":")[0];
      await wait_seen("the row after the second Ctrl+R", `${landed} @ ${row}:${row.length - 1}`);
    });

  // `document.activeElement` is the shadow host while the focus sits in the box, so a register write that reads it alone keeps the chip placeholder.
  await run_case("shadow: a yank over a chip and a put leave no chip placeholder in the text", async () => {
    const page_id = "rich_marks_shadow";
    await open_page("rich", page_id, { new_tab: true });
    await wait_label(page_id, "INSERT");
    await wait_takes_keys(page_id);
    await in_active_tab(`document.getElementById("shadow_host").shadowRoot.getElementById("box").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await press_keys("j", "y", "y", "P");
    await wait_lines(["one two", "three four", "three Xfour", "five"]);
    const doc = await lines_of();
    expect(!doc.includes("\ufffc"), `the text holds a chip placeholder: ${doc}`);
  });

  await run_case("plain: V > on one row that holds a chip shifts the row and keeps the chip", async () => {
    const page_id = "rich_plain_marks_shift";
    await enter(page_id);
    await press_keys("0", "j");
    await press_keys("V");
    await wait_label(page_id, "VIM [VL]");
    await press_keys(">");
    await wait_label(page_id, "VIM [N]");
    await wait_lines(["one two", "    three Xfour", "five"]);
    const marks = await in_active_tab(`document.body.dataset.marks`);
    expect(marks === JSON.stringify([["two"], 1]), `the bold runs and the chip count are ${marks}`);
  });

  await run_case("model: A padding that the host collapses keeps the refusal that the field changed the edit", async () => {
    const page_id = "rich_model_split_collapse_block";
    await enter(page_id);
    await press_keys("j", "0", "w");
    await block(page_id, ["j"], "A");
    await wait_label(page_id, "VIM [I]");
    const mark = events.length;
    await press_keys("Y");
    await wait_lines(["one two", "three fYour", "five"]);
    await escape();
    await wait_event(mark, (event) => event.type === "toast" && event.page_id === page_id, "the toast of the refused padding");
    expect(label_of(page_id) === "VIM [N]", `badge ${label_of(page_id)}`);
  });

  await run_case("model: u and Ctrl+R go through the page's own history keys, never the browser's undo", async () => {
    await enter("rich_model_history");
    await press_keys("0", "x");
    await wait_lines(["ne two", "three four", "five"]);
    await press_keys("u");
    await wait_lines(START);
    await press_keys(...CTRL("r"));
    await wait_lines(["ne two", "three four", "five"]);
    const counts = JSON.parse(await in_active_tab(`JSON.stringify([document.body.dataset.undoKeys, document.body.dataset.nativeUndo])`));
    expect(counts[0] === "2" && counts[1] === "0", `the page saw ${counts[0]} undo keys and ${counts[1]} native undos`);
  });

  await run_case("model: Ctrl+R with nothing to redo keeps the text, before any undo and after a redo", async () => {
    await enter("rich_model_spare_redo");
    const toast_text = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent).find(Boolean) ?? ""`);
    const deleted = ["two", "three four", "five"];
    await press_keys("0", "d", "w");
    await wait_lines(deleted);
    await press_keys(...CTRL("r"));
    await poll_until("the toast of a redo with nothing to redo", async () => (await toast_text()).includes("Nothing to redo"));
    expect((await lines_of()) === JSON.stringify(deleted), `Ctrl+R left ${await lines_of()}`);
    await press_keys("u");
    await wait_lines(START);
    await press_keys(...CTRL("r"));
    await wait_lines(deleted);
    await press_keys(...CTRL("r"));
    await sleep(300);
    expect((await lines_of()) === JSON.stringify(deleted), `the second Ctrl+R left ${await lines_of()}`);
  });

  await run_case("model: u and Ctrl+R reach a history that reads the legacy key code", async () => {
    await enter("rich_model_keycode");
    await press_keys("0", "x");
    await wait_lines(["ne two", "three four", "five"]);
    await press_keys("u");
    await wait_lines(START);
    await press_keys(...CTRL("r"));
    await wait_lines(["ne two", "three four", "five"]);
    expect((await in_active_tab(`document.body.dataset.nativeUndo`)) === "0", "the browser's undo ran");
  });

  // The split stand-in merges an edit into the entry of the typing before it in the same paragraph, as ProseMirror merges an adjacent edit within 500 ms. No entry then ends at the text before the `x`, so the walk goes back to where it began and takes one entry, and the older row 3 text stays.
  await run_case("model: an x merged into the typing before it leaves older text when u walks back", async () => {
    const page_id = "rich_model_split_merged";
    await enter(page_id);
    await press_keys("G", "A");
    await wait_label(page_id, "VIM [I]");
    await press_keys("!");
    await wait_lines(["one two", "three four", "five!"]);
    await escape();
    await wait_label(page_id, "VIM [N]");
    await press_keys("g", "g", "A");
    await wait_label(page_id, "VIM [I]");
    await press_keys("?");
    await wait_lines(["one two?", "three four", "five!"]);
    await escape();
    await wait_label(page_id, "VIM [N]");
    await press_keys("0", "x");
    await wait_lines(["ne two?", "three four", "five!"]);
    await press_keys("u");
    await wait_lines(["one two", "three four", "five!"]);
    await sleep(200);
    expect((await lines_of()) === JSON.stringify(["one two", "three four", "five!"]), `u left ${await lines_of()}`);
    await press_keys(...CTRL("r"));
    await wait_lines(["ne two?", "three four", "five!"]);
  });

  // Two Enters in a row are one step of the browser's undo. The stand-in keeps a run in one step.
  for (const [page_id, name, keys, run_lines] of [
    ["rich_plain_run_enters", "plain: u of a Replace run with two Enters", ["a", "-k", "Return", "-k", "Return", "b"], ["ne two", "a", "", "bree four", "five"]],
    ["rich_model_split_run", "model: u of a Replace run that the editor keeps in one step", ["a", "b", "c"], ["ne two", "abcee four", "five"]],
  ])
    await run_case(`${name} stops at the text from before the run, Ctrl+R brings it back, and a count takes the x before it too`, async () => {
      await enter(page_id);
      const before_run = ["ne two", "three four", "five"];
      await press_keys("0", "x");
      await wait_lines(before_run);
      await press_keys("j", "0", "R");
      await wait_label(page_id, "VIM [R]");
      for (let at = 0; at < keys.length; at++) await press_keys(...(keys[at] === "-k" ? [keys[at], keys[++at]] : [keys[at]]));
      await escape();
      await wait_label(page_id, "VIM [N]");
      await wait_lines(run_lines);
      for (const _ of [1, 2]) {
        await press_keys("u");
        await wait_lines(before_run);
        await sleep(150);
        expect((await lines_of()) === JSON.stringify(before_run), `u left ${await lines_of()}`);
        await press_keys(...CTRL("r"));
        await wait_lines(run_lines);
        await sleep(150);
        expect((await lines_of()) === JSON.stringify(run_lines), `Ctrl+R left ${await lines_of()}`);
      }
      await press_keys("2", "u");
      await wait_lines(START);
      await press_keys("2", ...CTRL("r"));
      await wait_lines(run_lines);
    });

  await run_case("plain: u in a box that fills itself when empty puts the typed text back, after an insert and after a Replace run, and the next u leaves it", async () => {
    const toast_text = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent).find(Boolean) ?? ""`);
    for (const key of ["i", "R"]) {
      const page_id = `rich_plain_refill_${key}`;
      await enter(page_id);
      await in_active_tab(`{ const box = document.getElementById("box"); box.innerHTML = "<p><br></p>"; getSelection().collapse(box.firstChild, 0); box.addEventListener("input", () => { if (!box.textContent.trim()) box.innerHTML = "<p>0</p>"; }); } 0`);
      await press_keys(key);
      await wait_label(page_id, key === "i" ? "VIM [I]" : "VIM [R]");
      await press_keys("O", "r", "d", "e", "r");
      await wait_lines(["Order"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await press_keys("u");
      await poll_until("the toast of the undo", async () => (await toast_text()).endsWith("could not return"));
      await wait_lines(["Order"]);
      await press_keys("u");
      await poll_until("the toast of the next undo", async () => (await toast_text()).includes("Nothing to undo"));
      expect((await lines_of()) === JSON.stringify(["Order"]), `the text went: ${await lines_of()}`);
    }
  });

  // The page answers the undo with rows of its own above and below the chip, so the text that goes back differs on both sides of it.
  await run_case("plain: a text put back around a chip that the page still shows keeps the chip, after an x and after a Replace run, and also where the page dropped another chip", async () => {
    const chip = '<span contenteditable="false" data-chip>X</span>';
    for (const [name, first_row, keys, rows_after] of [
      ["x", "one", ["x"], ["ne", "three Xfour", "five"]],
      ["run", "one", ["R", "a", "b"], ["abe", "three Xfour", "five"]],
      // Two chips stood in the text and the page shows one, which takes the first place.
      ["dropped", `one${chip}`, ["x"], ["neX", "three four", "five"]],
    ]) {
      const page_id = `rich_plain_marks_put_back_${name}`;
      await enter(page_id);
      const rows = (first, last) => `<p>${first}</p><p>three ${chip}four</p><p>${last}</p>`;
      await in_active_tab(`{ const box = document.getElementById("box"); box.innerHTML = ${JSON.stringify(rows(first_row, "five"))}; getSelection().collapse(box.firstChild.firstChild, 0); box.addEventListener("input", (event) => { if (event.inputType === "historyUndo") box.innerHTML = ${JSON.stringify(rows("page", "rows"))}; }); } 0`);
      for (const key of keys) await press_keys(key);
      await wait_lines(name === "dropped" ? ["neX", "three Xfour", "five"] : rows_after);
      if (name === "run") await escape();
      await wait_label(page_id, "VIM [N]");
      await press_keys("u");
      await wait_lines(rows_after);
      await sleep(200);
      const [, chips] = JSON.parse(await in_active_tab(`document.body.dataset.marks`));
      expect(chips === 1 && (await lines_of()) === JSON.stringify(rows_after), `${name}: ${chips} chips, rows ${await lines_of()}`);
    }
  });

  await run_case("model: u with nothing to undo runs no browser undo, which would rewrite the page's history", async () => {
    await enter("rich_model_empty_history");
    await press_keys("u");
    await poll_until("the undo key", async () => (await in_active_tab(`document.body.dataset.undoKeys`)) === "1");
    await sleep(200);
    const state = JSON.parse(await in_active_tab(`JSON.stringify([document.body.dataset.doc, document.body.dataset.nativeUndo])`));
    expect(state[0] === JSON.stringify(START) && state[1] === "0", `doc ${state[0]}, native undos ${state[1]}`);
  });

  // A CodeMirror 6 host belongs to the editor bundle, also when that bundle finds no view. An edit of the DOM behind the editor's back would be wrong there.
  await run_case("the host of a CodeMirror 6 editor with no view gets no rich box: the field is back in plain insert and no vim key edits it", async () => {
    const page_id = "rich_plain_wrapped";
    await open_page("rich", page_id, { new_tab: true });
    await wait_label(page_id, "INSERT");
    await wait_takes_keys(page_id);
    const mark = events.length;
    await press_keys(...ALT("n"));
    await wait_event(mark, (event) => event.type === "indicator" && event.page_id === page_id && event.label.startsWith("VIM"), "the entry");
    await wait_label(page_id, "INSERT");
    await sleep(300);
    expect(label_of(page_id) === "INSERT", `badge ${label_of(page_id)}`);
    expect((await lines_of()) === JSON.stringify(["one two", "three four", "five"]), `the text changed: ${await lines_of()}`);
  });
}
