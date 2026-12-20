// Vim mode in the command line of a web page, with real keys: <A-n> and Escape with `vim_on_escape`, the order of keys typed while the chunk loads, list mode, undo, registers and the page search.
// DESERTFOX_SHOT_DIR set takes a screenshot of each mode label in each ui style.
import { evaluate_in_chrome, evaluate_in_page_frames } from "./rdp.mjs";
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["cmdline"];

const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;

const STYLES = ["reticle", "neovim", "modern", "terminal"];

export async function run_cases({ rdp, run_case, setup, expect, open_page, press_keys, poll_until, wait_cmdline, open_cmdline, type_in_line, run_line, in_background, in_active_tab, take_shot, sleep, events, wait_event, scroll_of }) {
  const shot_dir = process.env.DESERTFOX_SHOT_DIR;
  const escape = () => press_keys("-k", "Escape");
  const read_line = async () =>
    (await evaluate_in_page_frames(rdp, "cmdline.html", ((frame_window) => {
      const { document } = frame_window;
      const [label, input, row] = ["#vim", "#line", ".desertfox-cmdline-row"].map((selector) => document.querySelector(selector));
      const box = label.getBoundingClientRect();
      return { label: label.textContent, value: input.value, start: input.selectionStart, end: input.selectionEnd, note: document.querySelector("#note").textContent, scripts: [...document.scripts].map((script) => script.src.split("/").pop()), color: frame_window.getComputedStyle(label).color, text_color: frame_window.getComputedStyle(input).color, fits: box.width === 0 || (box.right <= document.querySelector(".desertfox-cmdline-prompt").getBoundingClientRect().left && box.bottom <= row.getBoundingClientRect().bottom) };
    }).toString()))[0];
  const wait_line = async (check, what) => {
    let state;
    await poll_until(what, async () => (state = await read_line()) !== undefined && check(state)).catch((error) => {
      throw new Error(`${error.message} (line: ${JSON.stringify(state)})`);
    });
    return state;
  };
  const wait_label = (label) => wait_line((line) => line.label === label, `the label ${label}`);
  const wait_text = (value, label) => wait_line((line) => line.value === value && (label === undefined || line.label === label), `the text "${value}"${label ? ` in ${label}` : ""}`);
  const wait_closed = () => wait_cmdline((line) => !line.open, "the line to close");
  const set_vim_on_escape = async (on) => {
    await run_line(`:set -t vim_on_escape ${on}`, {});
    await wait_closed();
    await poll_until(`vim_on_escape to be ${on}`, async () => (await in_background(`browser.storage.session.get("desertfox_temp_settings").then((got) => JSON.stringify(got))`)).includes(`"vim_on_escape":${on}`));
  };

  await setup("open the page the cases use", () => open_page("page", "p75", { new_tab: true }));

  await run_case("setting off: no label and no vim code, and Escape closes the list and then the line", async () => {
    await open_cmdline();
    await type_in_line("scroll", { until: (line) => line.list_open });
    await escape();
    await wait_cmdline((line) => line.open && !line.list_open, "the first Escape to close the list");
    const line = await read_line();
    expect(line.label === "" && !line.scripts.includes("cmdline_vim.js"), `vim mode shows: ${JSON.stringify(line)}`);
    await escape();
    await wait_closed();
  });

  await run_case("setting off: Alt+N enters VIM [N], the edits land, and Enter runs the edited command", async () => {
    await open_cmdline();
    await type_in_line("wrong scroll.pixels --dy=999");
    await press_keys(...ALT("n"));
    await wait_label("VIM [N]");
    await press_keys("0", "d", "w");
    await wait_text("scroll.pixels --dy=999");
    await press_keys("$", "F", "9", "0");
    await press_keys("f", "9", "c", "3", "l", "1", "2", "0");
    await wait_text("scroll.pixels --dy=120", "VIM [I]");
    await escape();
    await wait_label("VIM [N]");
    const mark = events.length;
    await press_keys("-k", "Return");
    await wait_event(mark, scroll_of("p75"), "the edited command to scroll the page");
    await wait_closed();
  });

  // Every key arrives within a few milliseconds of Alt+N, before cmdline_vim.js has loaded in this new frame.
  await run_case("keys typed at once after Alt+N keep their order while the chunk loads", async () => {
    for (let round = 0; round < 5; round++) {
      await open_cmdline();
      await type_in_line("one two three");
      await press_keys(...ALT("n"), "b", "c", "w", "n", "e", "w", "-k", "Escape", "0", "x", "x", "P");
      await wait_text("ne two new", "VIM [N]");
      await press_keys("-k", "Escape");
      await wait_closed();
    }
  });

  await run_case("the line opened, filled, edited and closed in one burst leaves the next key to the page", async () => {
    const mark = events.length;
    await press_keys(":", "a", "b", ...ALT("n"), "x", "-k", "Escape", "j");
    await wait_event(mark, scroll_of("p75"), "j after the close to scroll the page", 8000);
    await wait_closed();
  });

  await run_case("u takes back one command and its typed text, and after a history step it takes back nothing older", async () => {
    await run_line(":scroll.pixels --dy=1");
    await wait_closed();
    await open_cmdline();
    await press_keys(...ALT("n"));
    await wait_label("VIM [N]");
    await press_keys("k");
    await wait_text("scroll.pixels --dy=1");
    await press_keys("u");
    await wait_line((line) => line.note === "Nothing to undo", "the note of u");
    await press_keys("0", "c", "w", "z", "o", "o", "m", "-k", "Escape");
    await wait_text("zoom.pixels --dy=1", "VIM [N]");
    await press_keys("u");
    await wait_text("scroll.pixels --dy=1");
    await press_keys(...CTRL("r"));
    await wait_text("zoom.pixels --dy=1");
    await escape();
    await wait_closed();
  });

  await run_case("a yank in the line goes back in with p, and keys after p wait for the register", async () => {
    await open_cmdline();
    await type_in_line("ab cd");
    await press_keys(...ALT("n"));
    await wait_label("VIM [N]");
    await press_keys("0", "y", "i", "w", "$", "p", "x", "0", "P");
    await wait_text("bab cda");
    await escape();
    await wait_closed();
  });

  await run_case('"+yiw writes the system clipboard from the line, and "*p puts what another program copied', async () => {
    await open_cmdline();
    await type_in_line("ab cd");
    await press_keys(...ALT("n"));
    await wait_label("VIM [N]");
    await press_keys("0", '"', "+", "y", "i", "w");
    await poll_until("the clipboard to hold ab", async () => (await evaluate_in_chrome(rdp, clipboard_text)) === "ab");
    await evaluate_in_chrome(rdp, `(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString("XY"); })()`);
    await poll_until("the clipboard to hold XY", async () => (await evaluate_in_chrome(rdp, clipboard_text)) === "XY");
    await press_keys("$", '"', "*", "p", "x", "0", "P");
    await wait_text("Yab cdX", "VIM [N]");
    await escape();
    await wait_closed();
  });

  await run_case("/ with vim edits: the search follows the text, and Enter keeps the match", async () => {
    await open_page("find_scroll", "p75_find", { new_tab: true });
    await press_keys("/");
    await type_in_line("marker twox");
    await press_keys(...ALT("n"));
    await wait_label("VIM [N]");
    await press_keys("x");
    await wait_line((line) => line.value === "marker two" && /^\d+ of \d+$/.test(line.note), "the search to find the edited text");
    await press_keys("-k", "Return");
    await wait_closed();
  });

  await setup("turn vim_on_escape on", () => set_vim_on_escape(true));

  await run_case("setting on: VIM [I] from the open, Escape keeps the list and j moves as Down does, and two Escapes close the line", async () => {
    await open_cmdline();
    await wait_label("VIM [I]");
    await type_in_line("scroll", { until: (line) => line.list_open && line.rows > 2 });
    await escape();
    await wait_label("VIM [N]");
    const before = await wait_cmdline((line) => line.list_open && line.rows > 2, "the list to stay open");
    expect(before.selected === null, `a row was picked: ${JSON.stringify(before)}`);
    await press_keys("j");
    const by_j = await wait_cmdline((line) => line.selected !== null, "j to pick the first row");
    await press_keys("-k", "Down");
    const by_down = await wait_cmdline((line) => line.selected !== by_j.selected, "Down to pick the next row");
    await press_keys("k");
    await wait_cmdline((line) => line.selected === by_j.selected && line.value === by_j.value, "k to go back");
    await press_keys("j");
    await wait_cmdline((line) => line.selected === by_down.selected && line.value === by_down.value, "j to pick the row Down picked");
    await escape();
    await wait_closed();
  });

  await run_case("Tab starts list mode from VIM [N], Escape goes back to it where x edits the text, and i types", async () => {
    for (const id of ["p75_one", "p75_two"]) await open_page("page", id, { new_tab: true });
    const tab_count = () => in_background(`browser.tabs.query({}).then((tabs) => tabs.length)`);
    const tabs_before = await tab_count();
    await open_cmdline();
    await type_in_line("tab p75", { until: (line) => line.row_texts.length >= 3 });
    await escape();
    await wait_label("VIM [N]");
    await press_keys("-k", "Tab");
    await wait_cmdline((line) => line.note.startsWith("list:") && line.selected !== null, "list mode");
    await wait_label("LIST");
    await escape();
    const back = await wait_label("VIM [N]");
    expect(back.start === back.value.length - 1, `the cursor is not on the last character: ${JSON.stringify(back)}`);
    await press_keys("x");
    await wait_text(back.value.slice(0, -1), "VIM [N]");
    expect((await tab_count()) === tabs_before, "x closed a tab");
    await press_keys("-k", "Tab");
    await wait_label("LIST");
    await press_keys("i");
    await wait_label("VIM [I]");
    await escape();
    await wait_label("VIM [N]");
    await escape();
    await wait_closed();
    expect((await tab_count()) === tabs_before, "a tab closed");
  });

  for (const style of STYLES) {
    await run_case(`the ${style} look shows the label beside the prompt in each mode`, async () => {
      await run_line(`:set -t ui_style ${style}`);
      await wait_closed();
      await poll_until(`the stored style to read ${style}`, async () => (await in_background(`browser.storage.local.get("desertfox_theme").then((stored) => stored.desertfox_theme?.ui_style?.name)`)) === style);
      const shot = async (name) => {
        const line = await read_line();
        expect(line.fits && line.color !== line.text_color, `the label in ${name}: ${JSON.stringify(line)}`);
        if (!shot_dir) return;
        await sleep(400);
        await take_shot(`${shot_dir}/vim-cmdline-${style}-${name}.png`);
      };
      await open_cmdline();
      await type_in_line("tab p75", { until: (line) => line.row_texts.length >= 3 });
      await wait_label("VIM [I]");
      await shot("insert");
      await escape();
      await wait_label("VIM [N]");
      await shot("normal");
      await press_keys("v", "b");
      await wait_label("VIM [V]");
      await shot("visual");
      await press_keys("-k", "Tab");
      await wait_label("LIST");
      await shot("list");
      await escape();
      await wait_label("VIM [N]");
      await escape();
      await wait_closed();
    });
  }
}
