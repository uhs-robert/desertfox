// Vim mode in a code editor that keeps its own text: the `vim_editor` bundle reads the editor through its own model and lands each edit there. Real key presses, Alt+N as the entry. The /editor fixture (editor_pages.mjs) has stand-ins for CodeMirror 5, CodeMirror 6, Ace and Monaco, each with its own text, selection and history. An editor that cannot take the mode (its own vim on, read-only, too large) leaves the field in plain insert with no message.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["keys", "vim"];

const START = ["one two", "three four", "five"];

export async function run_cases({ config_copy, load_config_dir, setup, open_page, press_keys, in_active_tab, poll_until, wait_takes_keys, wait_event, events, expect, sleep, run_case }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const labels_since = (mark, page_id) => events.slice(mark).filter((event) => event.type === "indicator" && event.page_id === page_id).map((event) => event.label);
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label);
  const lines_of = () => in_active_tab(`document.body.dataset.doc`);
  const wait_lines = (expected) => poll_until(`lines ${JSON.stringify(expected)}`, async () => (await lines_of()) === JSON.stringify(expected));
  const undo_steps = () => in_active_tab(`document.body.dataset.undoSteps`);
  const escape = () => press_keys("-k", "Escape");
  const toasts_since = (mark, page_id) => events.slice(mark).filter((event) => event.type === "toast" && event.page_id === page_id);
  // The toast text sits in a closed shadow root. The extension's own world reads it with openOrClosedShadowRoot.
  const toast_text = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent).find(Boolean) ?? ""`);
  const focus_input = (page_id) => in_active_tab(`(${page_id.includes("shadow")} ? document.getElementById("shadow_host").shadowRoot : document).getElementById("input").focus(); 0`);

  // The setting vim_on_escape is on for the pages whose id starts with von_ (a site row) and off elsewhere.
  await setup("load a config with vim_on_escape on for the von_ pages", async () => {
    const dir = config_copy();
    appendFileSync(join(dir, "settings.toml"), '\n[[site_rules]]\nsite = "*://127.0.0.1/*?id=von_*"\nvim_on_escape = true\n');
    await load_config_dir(dir);
  });
  const focused_id = () => in_active_tab(`(document.activeElement?.id ?? "")`);

  // A page with the editor's hidden textarea focused, before any entry.
  async function open_editor(page_id) {
    await open_page("editor", page_id, { new_tab: true });
    await wait_label(page_id, "INSERT");
    await wait_takes_keys(page_id);
    await focus_input(page_id);
  }

  // Entered into vim mode and ready for a command of several keys: only a session reports a visual part, so `v` proves it is up.
  async function enter(page_id) {
    await open_editor(page_id);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await press_keys("v");
    await wait_label(page_id, "VIM [V]");
    await escape();
    await wait_label(page_id, "VIM [N]");
  }

  // The same keys on the plain stand-in and on the one in a shadow root.
  for (const kind of ["cm5", "cm5_shadow", "cm6", "cm6_old", "ace", "monaco"]) {
    await run_case(`${kind}: a word, a character and a line delete, then a put, land in the editor's own text`, async () => {
      await enter(`editor_${kind}_delete`);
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
  }

  // Two keys sent together reach the editor within one timer tick of Ace's own, which would join the second edit to the first.
  for (const kind of ["cm5", "cm6", "ace", "monaco"]) {
    await run_case(`${kind}: each engine edit is one undo step of the editor, keys sent together too, and u takes back one`, async () => {
      await enter(`editor_${kind}_steps`);
      await press_keys("x", "x");
      await wait_lines(["e two", "three four", "five"]);
      expect((await undo_steps()) === "2", `undo steps after two x: ${await undo_steps()}`);
      await press_keys("u");
      await wait_lines(["ne two", "three four", "five"]);
      expect((await undo_steps()) === "1", `undo steps after u: ${await undo_steps()}`);
    });
  }

  for (const kind of ["cm5", "cm6", "ace", "monaco"]) {
    await run_case(`${kind}: o opens a line, typing in its insert lands there, u takes the typing back and Ctrl+R puts it again`, async () => {
      const page_id = `editor_${kind}_open`;
      await enter(page_id);
      await press_keys("o");
      await wait_label(page_id, "VIM [I]");
      await press_keys("n", "e", "w");
      await wait_lines(["one two", "new", "three four", "five"]);
      await escape();
      await wait_label(page_id, "VIM [N]");
      await press_keys("u");
      await wait_lines(START);
      await press_keys(...CTRL("r"));
      await wait_lines(["one two", "new", "three four", "five"]);
    });

    await run_case(`${kind}: v with y, then p, puts the yanked text after the caret`, async () => {
      await enter(`editor_${kind}_yank`);
      await press_keys("0", "v", "l", "l", "y");
      await press_keys("$", "p");
      await wait_lines(["one twoone", "three four", "five"]);
    });
  }

  // The second editor of a page has its own text. Vim mode drives the one that has the text focus.
  await run_case("monaco with two editors: vim mode edits the focused one and leaves the other alone", async () => {
    const page_id = "editor_monaco_two";
    await open_editor(page_id);
    await in_active_tab(`document.getElementById("input2").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await press_keys("0", "x");
    await poll_until("the second editor's text", async () => (await in_active_tab(`document.body.dataset.docTwo`)) === JSON.stringify(["lpha beta", "gamma"]));
    expect((await lines_of()) === JSON.stringify(START), `the first editor changed: ${await lines_of()}`);
  });

  await run_case("cm5: keys pressed while the bundle loads are held and land in order", async () => {
    const page_id = "editor_cm5_held";
    await open_editor(page_id);
    await press_keys(...ALT("n"));
    await press_keys("d", "w");
    await wait_lines(["two", "three four", "five"]);
    await wait_label(page_id, "VIM [N]");
  });

  // An editor that refuses once the bundle is in: the badge may show VIM for a moment, then the field types as plain insert, and no toast shows.
  for (const [kind, reason] of [["cm5", "readonly"], ["cm5", "big"], ["cm6", "readonly"], ["cm6", "big"], ["cm6", "noinstance"], ["ace", "readonly"], ["ace", "big"], ["ace", "noenv"], ["monaco", "readonly"], ["monaco", "big"], ["monaco", "noglobal"]]) {
    await run_case(`${kind} with ${reason}: vim mode backs off into plain insert with no message`, async () => {
      const page_id = `editor_${kind}_${reason}`;
      await open_editor(page_id);
      const mark = events.length;
      await press_keys(...ALT("n"));
      await poll_until("the entry", async () => labels_since(mark, page_id).some((label) => label.startsWith("VIM")));
      await wait_label(page_id, "INSERT");
      await sleep(300);
      expect(label_of(page_id) === "INSERT", `badge ${label_of(page_id)}`);
      expect(toasts_since(mark, page_id).length === 0, "a toast showed");
    });
  }

  // The editor's own vim is read before any bundle loads, so DesertFox vim stays off there: no VIM badge, Alt+N says the field has no vim mode, and the keys are the editor's own.
  for (const kind of ["cm5", "cm6", "ace", "monaco"]) {
    await run_case(`${kind} with own vim: the badge stays INSERT, Alt+N starts no vim mode, and typing reaches the editor`, async () => {
      const page_id = `editor_${kind}_vim`;
      await open_editor(page_id);
      const mark = events.length;
      await press_keys(...ALT("n"));
      await wait_event(mark, (event) => event.type === "toast" && event.page_id === page_id, "the toast of the refused Alt+N");
      expect(!labels_since(mark, page_id).some((label) => label.startsWith("VIM")), "a VIM badge showed");
      await press_keys("Z");
      await wait_lines(["Zone two", "three four", "five"]);
      expect(label_of(page_id) === "INSERT", `badge ${label_of(page_id)}`);
    });
  }

  // A key held while the bundle loads replays once the load ends. In a read-only editor the typed text is refused by the editor itself, and no vim command runs. In vim mode the key would be eaten and the frame would be in normal mode.
  await run_case("cm5 read-only: keys typed right after Alt+N, before the bundle is in, leave the frame in insert, and the badge says so", async () => {
    const page_id = "editor_cm5_readonly_held";
    await open_editor(page_id);
    await press_keys(...ALT("n"));
    await press_keys("x", "d", "d");
    await wait_label(page_id, "INSERT");
    await sleep(500);
    expect(label_of(page_id) === "INSERT", `badge ${label_of(page_id)}`);
    expect((await lines_of()) === JSON.stringify(START), `a vim command ran: ${await lines_of()}`);
  });

  // A writable editor that refuses (over the size cap) takes the held letters as typing: they replay through the editing path, since a synthetic key event types nothing. The fixture publishes no text above 5000 characters, so the caret says where the typing landed.
  await run_case("cm5 over the size cap: letters typed right after Alt+N, before the bundle is in, type into the editor", async () => {
    const page_id = "editor_cm5_big_held";
    await open_editor(page_id);
    await press_keys(...ALT("n"));
    await press_keys("h", "i");
    await wait_label(page_id, "INSERT");
    await poll_until("the held letters typed", async () => (await in_active_tab(`document.body.dataset.caret`)) === "2");
  });

  // With the setting on, Escape enters the mode and is spent. A refusing editor then gets the plain Escape, so the field is left as with the setting off, each time.
  for (const kind of ["cm5", "cm6", "ace", "monaco"]) {
    await run_case(`setting on: Escape in a ${kind} editor that refuses leaves the field, each time, and one that accepts keeps it in vim mode`, async () => {
      const id = `von_${kind}_readonly`;
      await open_page("editor", id, { new_tab: true });
      await wait_label(id, "VIM [I]");
      await wait_takes_keys(id);
      for (let round = 0; round < 2; round++) {
        await focus_input(id);
        await wait_label(id, "VIM [I]");
        await escape();
        await wait_label(id, "NORMAL");
        expect((await focused_id()) !== "input", `${id}: the field kept the focus in round ${round}`);
      }
      await open_page("editor", `von_${kind}`, { new_tab: true });
      await wait_label(`von_${kind}`, "VIM [I]");
      await wait_takes_keys(`von_${kind}`);
      await escape();
      await wait_label(`von_${kind}`, "VIM [N]");
      expect((await focused_id()) === "input", "an editor that takes the mode lost the focus");
    });
  }

  // The editor's own vim has the Escape: DesertFox neither enters its mode nor leaves the field.
  for (const kind of ["cm5", "cm6", "ace", "monaco"]) {
    await run_case(`setting on: Escape in a ${kind} editor with its own vim reaches the editor, and the field keeps the focus and INSERT`, async () => {
      const id = `von_${kind}_vim`;
      await open_page("editor", id, { new_tab: true });
      await wait_label(id, "INSERT");
      await wait_takes_keys(id);
      await focus_input(id);
      await sleep(300);
      expect(label_of(id) === "INSERT", `badge ${label_of(id)}`);
      const mark = events.length;
      await escape();
      await wait_event(mark, (event) => event.type === "keydown" && event.key === "Escape" && event.page_id === id, "the page to see Escape");
      await sleep(300);
      expect(label_of(id) === "INSERT", `badge after Escape ${label_of(id)}`);
      expect((await focused_id()) === "input", "the field lost the focus");
    });
  }

  // The key that undoes is pressed on the editor, and a page that binds none leaves the text alone.
  await run_case("cm6 with no undo binding: u says there is nothing to undo, the text stays, and the next edit lands", async () => {
    const page_id = "editor_cm6_nohistory";
    await enter(page_id);
    await press_keys("x");
    await wait_lines(["ne two", "three four", "five"]);
    await press_keys("u");
    await poll_until("the notice of u", async () => (await toast_text()) === "Nothing to undo");
    expect((await lines_of()) === JSON.stringify(["ne two", "three four", "five"]), `u left ${await lines_of()}`);
    await press_keys("x");
    await wait_lines(["e two", "three four", "five"]);
  });

  // The page reporter listens on the window, as an app with an undo of its own does.
  await run_case("cm6: the undo and redo keys stay on the editor, so a key listener of the page hears neither", async () => {
    const page_id = "editor_cm6_page_keys";
    await enter(page_id);
    await press_keys("x");
    await wait_lines(["ne two", "three four", "five"]);
    const mark = events.length;
    await press_keys("u");
    await wait_lines(START);
    await press_keys(...CTRL("r"));
    await wait_lines(["ne two", "three four", "five"]);
    await sleep(300);
    const heard = events.slice(mark).filter((event) => event.type === "keydown" && event.page_id === page_id && /^[zy]$/.test(event.key)).map((event) => event.key);
    expect(heard.length === 0, `the page heard ${heard.join(" ")}`);
  });

  await run_case("cm6: u past the start of the history says so and changes nothing", async () => {
    const page_id = "editor_cm6_empty_history";
    await enter(page_id);
    await press_keys("u");
    await poll_until("the notice of u", async () => (await toast_text()) === "Nothing to undo");
    expect((await lines_of()) === JSON.stringify(START), `u left ${await lines_of()}`);
  });

  // The DOM holds eight of the lines, so a text read from it would lose the rest.
  await run_case("cm6 with lines that are not drawn: G and gg reach both ends, edits land there, and u takes them back", async () => {
    const page_id = "editor_cm6_long";
    const all = Array.from({ length: 600 }, (_, at) => `l${at + 1}`);
    await enter(page_id);
    await press_keys("G", "x");
    await wait_lines([...all.slice(0, -1), "600"]);
    await press_keys("g", "g", "d", "d");
    await wait_lines([...all.slice(1, -1), "600"]);
    await press_keys("u", "u");
    await wait_lines(all);
  });

  // The search panel sits inside `.cm-editor`. Its input is a field of its own, so an edit there must not land in the document.
  await run_case("cm6: vim mode in the input of the search panel edits that input and leaves the document alone", async () => {
    const page_id = "editor_cm6_search";
    await open_editor(page_id);
    await in_active_tab(`document.getElementById("search").focus(); 0`);
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await press_keys("0", "x");
    await poll_until("the edit in the search input", async () => (await in_active_tab(`document.getElementById("search").value`)) === "ind me");
    expect((await lines_of()) === JSON.stringify(START), `the document changed: ${await lines_of()}`);
  });
}
