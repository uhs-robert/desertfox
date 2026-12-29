// Vim mode in a Slate editor, such as Discord's message box: the edits go to the editor's own document, which the page draws a task later. Real key presses, Alt+N as the entry. The stand-in is slate_page.mjs. The page says its document on the body, one part for each row: `h1:Head|li:item one`.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["keys", "bundles", "vim"];

const START = "one two|three four|five";
const RICH = "h1:Head|li:item one|li:item two|a *bold* b @ c [link] d|image:|last row";

export async function run_cases({ config_copy, load_config_dir, setup, open_page, press_keys, in_active_tab, poll_until, wait_takes_keys, wait_event, events, expect, sleep, run_case }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const labels_since = (mark, page_id) => events.slice(mark).filter((event) => event.type === "indicator" && event.page_id === page_id).map((event) => event.label);
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const data = (name) => in_active_tab(`document.body.dataset.${name} ?? ""`);
  const wait_doc = async (expected) => {
    let doc;
    await poll_until(`the document ${expected}`, async () => (doc = await data("doc")) === expected).catch((error) => {
      throw new Error(`${error.message}, and it is ${doc}`);
    });
  };
  // The page has drawn what the document says.
  const wait_drawn = (text) => poll_until(`the drawn ${text}`, async () => (await in_active_tab(`document.getElementById("input").textContent.replaceAll("\\ufeff", "")`)) === text);
  const escape = () => press_keys("-k", "Escape");
  const toast_text = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent).find(Boolean) ?? ""`);
  const wait_toast = (text) => poll_until(`the toast ${text}`, async () => (await toast_text()) === text);

  await setup("load a config with vim_on_escape on for the von_ pages", async () => {
    const dir = config_copy();
    appendFileSync(join(dir, "settings.toml"), '\n[[site_rules]]\nsite = "*://127.0.0.1/*?id=von_*"\nvim_on_escape = true\n');
    await load_config_dir(dir);
  });

  async function open_editor(page_id) {
    await open_page("editor", page_id, { new_tab: true });
    await wait_label(page_id, "INSERT");
    await wait_takes_keys(page_id);
  }

  // `v` proves that the session is up, since only a session reports a visual part.
  async function enter(page_id) {
    await open_editor(page_id);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await press_keys("v");
    await wait_label(page_id, "VIM [V]");
    await escape();
    await wait_label(page_id, "VIM [N]");
  }

  // Each step is keys and the document they leave.
  const walk = async (steps) => {
    for (const [keys, doc] of steps) {
      await press_keys(...keys);
      await wait_doc(doc);
    }
  };

  await run_case("x, dd, p, J, u and Ctrl+R land in the document, and the page draws it", async () => {
    await enter("editor_slate_edits");
    await walk([
      [["x"], "ne two|three four|five"],
      [["d", "d"], "three four|five"],
      [["p"], "three four|ne two|five"],
      [["J"], "three four|ne two five"],
      [["u"], "three four|ne two|five"],
      [["u"], "three four|five"],
      [["u", "u"], START],
      [CTRL("r"), "ne two|three four|five"],
    ]);
    await wait_drawn("ne twothree fourfive");
  });

  await run_case("cw, o and R type where they should, a burst of keys lands in order, and each is one u", async () => {
    const page_id = "editor_slate_typing";
    await enter(page_id);
    await press_keys("c", "w", "X", "Y", "-k", "Escape");
    await wait_doc("XY two|three four|five");
    await press_keys("o", "n", "e", "w", "-k", "Escape");
    await wait_doc("XY two|new|three four|five");
    await wait_label(page_id, "VIM [N]");
    await press_keys("0", "R", "a", "b", "-k", "Escape");
    await wait_doc("XY two|abw|three four|five");
    await wait_label(page_id, "VIM [N]");
    await walk([
      [["u"], "XY two|new|three four|five"],
      [["u"], "XY two|three four|five"],
      [["u"], START],
      [CTRL("r"), "XY two|three four|five"],
    ]);
  });

  await run_case(". repeats, a count works, and a macro plays an insert", async () => {
    const page_id = "editor_slate_repeat";
    await enter(page_id);
    await walk([
      [["x", "."], "e two|three four|five"],
      [["2", "d", "d"], "five"],
      [["u"], "e two|three four|five"],
    ]);
    await press_keys("g", "g", "q", "a");
    await sleep(300);
    await press_keys("A", "Z", "-k", "Escape", "j", "q");
    await wait_doc("e twoZ|three four|five");
    await wait_label(page_id, "VIM [N]");
    await sleep(300);
    await press_keys("@", "a");
    await wait_doc("e twoZ|three fourZ|five");
  });

  await run_case("edits keep headings, lists, bold, links, mentions and images", async () => {
    await enter("editor_slate_rich");
    await walk([
      [["d", "d"], "li:item one|li:item two|a *bold* b @ c [link] d|image:|last row"],
      [["u"], RICH],
      [["j", "J"], "h1:Head|li:item one item two|a *bold* b @ c [link] d|image:|last row"],
      [["u"], RICH],
      [["j", "j", "0", "w", "x"], "h1:Head|li:item one|li:item two|a *old* b @ c [link] d|image:|last row"],
      [["w", "w", "x"], "h1:Head|li:item one|li:item two|a *old* b  c [link] d|image:|last row"],
      [["j", "d", "d"], "h1:Head|li:item one|li:item two|a *old* b  c [link] d|last row"],
    ]);
  });

  await run_case("a row with a mention puts as text, without the mention and with no message", async () => {
    await enter("editor_slate_rich_put");
    await press_keys("3", "j", "y", "y", "p");
    await poll_until("the put row", async () => (await data("doc")).split("|")[4].startsWith("a bold b  c link d"));
    await sleep(300);
    expect((await toast_text()) === "", `a toast showed: ${await toast_text()}`);
  });

  await run_case("an image row takes no typing and says so, and the keys after that type nothing", async () => {
    const page_id = "editor_slate_rich_image";
    await enter(page_id);
    await press_keys("4", "j", "i");
    await wait_toast("No Vim editing in an image row");
    await press_keys("x", "d", "d");
    await wait_toast("Press Escape first");
    await escape();
    await press_keys("x");
    await wait_toast("No Vim editing in an image row");
    expect((await data("doc")) === RICH, `the document changed: ${await data("doc")}`);
    expect(label_of(page_id) === "VIM [N]", `badge ${label_of(page_id)}`);
    await press_keys("d", "d");
    await wait_doc("h1:Head|li:item one|li:item two|a *bold* b @ c [link] d|last row");
  });

  await run_case("a page that takes no text gets its document back, and the toast says so", async () => {
    const page_id = "editor_slate_refuse";
    await enter(page_id);
    await press_keys("r", "X");
    await wait_toast("The field did not take the edit");
    await press_keys("j", "J");
    await sleep(300);
    expect((await data("doc")) === START, `the document changed: ${await data("doc")}`);
    expect(label_of(page_id) === "VIM [N]", `badge ${label_of(page_id)}`);
  });

  await run_case("j and k go by the rows a paragraph wraps to, g$ and dgj too, and Ctrl-V draws its block", async () => {
    await enter("editor_slate_wrap");
    const caret = async (keys, offset, row = 0) => {
      await press_keys(...keys);
      await poll_until(`the caret at ${row}:${offset}`, async () => (await data("caret")) === JSON.stringify({ path: [row, 0], offset }));
      await sleep(40);
    };
    // The rows are `alpha beta `, `gamma delta ` and `epsilon`.
    await caret(["l"], 1);
    await caret(["j"], 12);
    await caret(["j"], 24);
    await caret(["j"], 1, 1);
    await caret(["k"], 24);
    await caret(["k", "g", "$"], 22);
    await caret(["g", "0"], 11);
    await caret(["5", "j"], 7, 1);
    await press_keys("g", "g", "0", "l", ...CTRL("v"), "j", "l");
    await poll_until("the drawn block", async () => (await in_active_tab(`[...document.documentElement.children].filter((child) => child.popover === "manual").reduce((sum, child) => sum + (child.openOrClosedShadowRoot?.lastChild?.children.length ?? 0), 0)`)) > 0);
    await press_keys("d");
    await wait_doc("aha beta gamma delta epsilon|za eta");
  });

  await run_case("chat: Enter, the arrows and Tab reach the page in insert mode, and no vim key sends", async () => {
    const page_id = "editor_slate_chat";
    await enter(page_id);
    await press_keys("-k", "Return", "g", "g", "o", "n", "e", "w", "-k", "Escape");
    await wait_doc("one two|new|three four|five");
    await wait_label(page_id, "VIM [N]");
    await walk([
      [["y", "y", "p"], "one two|new|new|three four|five"],
      [["O", "t", "o", "p", "-k", "Escape"], "one two|new|top|new|three four|five"],
      [["u"], "one two|new|new|three four|five"],
      [["u"], "one two|new|three four|five"],
      [["u"], START],
    ]);
    expect((await data("sent")) === "0", "a vim key sent the message");
    await press_keys("g", "g", "0", "i", "-k", "Down", "-k", "Up", "-k", "Tab");
    await poll_until("the menu keys", async () => (await data("menu")) === "ArrowDown ArrowUp Tab ");
    await press_keys("-M", "shift", "-k", "Return", "-m", "shift");
    await wait_doc("|one two|three four|five");
    expect((await data("sent")) === "0", "Shift+Enter sent the message");
    await press_keys("-k", "Return");
    await poll_until("the message sent once", async () => (await data("sent")) === "1");
  });

  await run_case("chat: a long insert is one u, though the history has a step for each letter", async () => {
    const page_id = "editor_slate_chat_long";
    await enter(page_id);
    await press_keys("A", ...[..." and some more words"].flatMap((char) => (char === " " ? ["-k", "space"] : [char])), "-k", "Escape");
    await wait_doc("one two and some more words|three four|five");
    await wait_label(page_id, "VIM [N]");
    await walk([[["u"], START], [CTRL("r"), "one two and some more words|three four|five"]]);
  });

  // What is not as expected keeps the mode from starting: the badge may show VIM for a moment, then the box types.
  for (const reason of ["nolink", "old", "table"]) {
    await run_case(`${reason}: vim mode backs off into plain insert with no message, and the box types`, async () => {
      const page_id = `editor_slate_${reason}`;
      await open_editor(page_id);
      const mark = events.length;
      await press_keys(...ALT("n"));
      await poll_until("the entry", async () => labels_since(mark, page_id).some((label) => label.startsWith("VIM")));
      await wait_label(page_id, "INSERT");
      await sleep(300);
      expect(label_of(page_id) === "INSERT", `badge ${label_of(page_id)}`);
      expect((await toast_text()) === "", `a toast showed: ${await toast_text()}`);
      await press_keys("Z");
      await wait_doc(`Z${START}`);
    });
  }

  await run_case("a text box inside an image of the editor is a field of its own", async () => {
    const page_id = "editor_slate_field";
    await open_editor(page_id);
    await in_active_tab(`document.getElementById("caption").focus(); document.getElementById("caption").setSelectionRange(0, 0); 0`);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await press_keys("0", "x");
    await poll_until("the edit in the text box", async () => (await in_active_tab(`document.getElementById("caption").value`)) === "aption");
    expect((await data("doc")) === RICH, `the document changed: ${await data("doc")}`);
  });

  await run_case("setting on: Escape enters the mode in the editor, and leaves the field where the mode cannot start", async () => {
    await open_page("editor", "von_slate", { new_tab: true });
    await wait_label("von_slate", "VIM [I]");
    await wait_takes_keys("von_slate");
    await escape();
    await wait_label("von_slate", "VIM [N]");
    await press_keys("x");
    await wait_doc("ne two|three four|five");
    await open_page("editor", "von_slate_nolink", { new_tab: true });
    await wait_label("von_slate_nolink", "VIM [I]");
    await wait_takes_keys("von_slate_nolink");
    const mark = events.length;
    await escape();
    await wait_label("von_slate_nolink", "NORMAL");
    await wait_event(mark, (event) => event.type === "indicator" && event.page_id === "von_slate_nolink", "the end of the mode");
    expect((await data("doc")) === START, `the document changed: ${await data("doc")}`);
  });
}
