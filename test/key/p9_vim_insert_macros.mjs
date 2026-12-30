// The insert keys of a macro: recorded as pressed and replayed in every kind of field vim mode works in, the text that an IME, a paste, a page or an editor puts in, and the keys typed while a macro plays.
import { createServer } from "node:http";
import { ALT, CTRL } from "./harness.mjs";
import { evaluate_in_chrome } from "./rdp.mjs";

export const areas = ["keys", "bundles", "vim"];

export async function run_cases({ run_case, open_page, press_keys, in_active_tab, in_background, rdp, url_of, wait_event, wait_takes_keys, poll_until, events, sleep, settle_focus, expect, on_teardown }) {
  const chrome = (code) => evaluate_in_chrome(rdp, code);
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label).catch(async (error) => { throw new Error(`${error.message}, label ${label_of(page_id)}, toast ${await toast_text()}, field ${await in_active_tab(`document.getElementById("f")?.value ?? document.getElementById("f")?.innerText ?? document.body.dataset.doc`)}`); });
  // The text of the field under test, and its selection as two flat offsets where it has a caret API.
  const text_of = (id = "f") => in_active_tab(`(() => { const el = document.getElementById(${JSON.stringify(id)}); return el.value ?? el.innerText; })()`);
  const wait_text = (expected, id = "f") => poll_until(`${id} to hold ${JSON.stringify(expected)}`, async () => (await text_of(id)) === expected).catch(async (error) => { throw new Error(`${error.message}, it holds ${JSON.stringify(await text_of(id))}, toast ${await toast_text()}`); });
  const caret = () => in_active_tab(`(() => { const el = document.getElementById("f"); return [el.selectionStart, el.selectionEnd].join(); })()`);
  // The toast text sits in a closed shadow root, which the extension's own world can read.
  const toast_text = () => in_active_tab(`(() => {
    const host = [...document.documentElement.children].find((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast"));
    return host ? host.openOrClosedShadowRoot.querySelector(".desertfox-toast")?.textContent ?? "" : "";
  })()`);
  const wait_toast = (text) => poll_until(`the toast ${text}`, async () => (await toast_text()).includes(text));
  const register = (name) => in_active_tab(`browser.runtime.sendMessage({ type: "register_read", name: ${JSON.stringify(name)} })`);
  const wait_steps = (name, expected) =>
    poll_until(`register ${name} to hold ${JSON.stringify(expected)}`, async () => JSON.stringify(await register(name)) === JSON.stringify(expected)).catch(async (error) => {
      throw new Error(`${error.message}, it holds ${JSON.stringify(await register(name))}`);
    });
  const vim = (keys) => ({ id: "vim.keys", args: { mode: "vim", keys } });
  const insert = (keys) => ({ id: "vim.keys", args: { mode: "insert", keys } });
  const ESCAPE = { id: "mode.escape", args: {} };
  const store_macro = (name, steps) => in_background(`browser.storage.local.set({ ${JSON.stringify(`desertfox_register_${name}`)}: ${JSON.stringify(steps)} })`);
  const escape = () => press_keys("-k", "Escape");
  const key = (name) => ["-k", name];
  const shifted = (name) => ["-M", "shift", "-k", name, "-m", "shift"];
  const with_ctrl = (name) => ["-M", "ctrl", "-k", name, "-m", "ctrl"];

  const reset = (value) => in_active_tab(`(() => { const el = document.getElementById("f"); if ("value" in el) el.value = ${JSON.stringify(value)}; else el.innerHTML = ${JSON.stringify(value)}; el.focus(); if (el.selectionStart != null) el.setSelectionRange(0, 0); return 0; })()`);
  // A case that failed can leave its recording on, which would fail every case after it.
  const end_recording = () => in_background(`browser.storage.session.remove("desertfox_macro_recording")`);
  // A page with one field, in vim mode with the caret at the start of its text.
  const open_new_tab = (page_id) => open_page("page", page_id, { new_tab: true });
  async function vim_on(page_id, html, value = "", script = "", open = open_new_tab) {
    await end_recording();
    await open(page_id);
    await settle_focus();
    await wait_takes_keys(page_id);
    await in_active_tab(`document.body.innerHTML = ${JSON.stringify(html)}; ${script}; document.getElementById("f").focus(); 0`);
    await wait_label(page_id, "INSERT");
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
    await reset(value);
    await press_keys("0");
  }
  const record = async (page_id, name, ...keys) => {
    await press_keys("q", name);
    await wait_label(page_id, `VIM [N] recording @${name}`);
    await press_keys(...keys);
    await escape();
    await wait_label(page_id, `VIM [N] recording @${name}`);
    await press_keys("q");
    await wait_label(page_id, "VIM [N]");
  };
  const TEXTAREA = '<textarea id="f" rows="6" cols="40"></textarea>';

  // Keeps a replay waiting: the load answers 204 after a pause, so the page stays.
  let nothing_ms = 1200;
  const slow_server = createServer((request, response) => {
    if (request.url === "/next") return void (response.writeHead(200, { "content-type": "text/html" }), response.end("<!doctype html><title>next</title><p>next</p>"));
    setTimeout(() => (response.writeHead(204), response.end()), nothing_ms);
  });
  await new Promise((resolve) => slow_server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => (slow_server.closeAllConnections(), slow_server.close(resolve))));
  const PAUSE = { id: "open.url", args: { url: `http://127.0.0.1:${slow_server.address().port}/nothing`, where: "here" } };

  // Each group of keys is recorded in its own insert. The replay from the same start has to give the same text and the same selection as Firefox gave the user.
  await run_case("the keys of an insert in a textarea replay as Firefox ran them", async () => {
    const start = "one two  three\n  four\n\nfive, six";
    const groups = {
      letters: ["i", "a", "b", "<", " ", "7", ...key("BackSpace"), ...key("BackSpace"), "c"],
      left_right: ["A", "x", ...key("Left"), ...key("Left"), "y", ...key("Right"), "z", ...key("Delete")],
      words: ["A", ...with_ctrl("BackSpace"), ...with_ctrl("Left"), "x", ...with_ctrl("Right"), "y", ...with_ctrl("Delete")],
      lines: ["A", ...key("Down"), "a", ...key("Down"), "b", ...key("Down"), "c", ...key("Down"), "d", ...key("Up"), ...key("Up"), "e", ...key("Up"), ...key("Up"), "f"],
      ends: ["i", ...key("End"), "a", ...key("Down"), ...key("Home"), "b", ...with_ctrl("End"), "c", ...with_ctrl("Home"), "d"],
      select: ["A", ...shifted("Left"), ...shifted("Left"), "x", ...shifted("Home"), "y", ...key("Down"), ...shifted("Down"), ...key("BackSpace"), "z"],
      enter: ["A", ...key("Return"), "x", ...key("Return"), ...key("Return"), ...key("BackSpace"), "y"],
      all: ["i", ...CTRL("a"), "n", "e", "w"],
    };
    await vim_on("vi_exact", TEXTAREA, start);
    for (const [name, keys] of Object.entries(groups)) {
      await reset(start);
      await record("vi_exact", "a", ...keys);
      const [text, place] = [await text_of(), await caret()];
      await reset(start);
      await press_keys("@", "a");
      await wait_text(text).catch(async (error) => { throw new Error(`${name}: ${error.message}, steps ${JSON.stringify(await register("a"))}`); });
      await wait_label("vi_exact", "VIM [N]");
      expect((await caret()) === place, `${name}: the caret is at ${await caret()}, not ${place}, steps ${JSON.stringify(await register("a"))}`);
    }
  });

  await run_case("word keys and a Backspace on an accent or an emoji replay as Firefox ran them", async () => {
    await vim_on("vi_marks", TEXTAREA);
    for (const [name, start, keys] of [
      ["accent_right", "xe\u0301 y", ["i", ...with_ctrl("Right"), "Z"]],
      ["emoji_right", "\u{1f600} y", ["i", ...with_ctrl("Right"), "Z"]],
      ["accent_delete", "xe\u0301 y", ["i", ...with_ctrl("Delete")]],
      ["emoji_select", "\u{1f600} y", ["i", "-M", "ctrl", ...shifted("Right"), "-m", "ctrl", "Z"]],
      // Firefox takes the accent alone here, and a replayed Backspace takes the letter too.
      ["accent_back", "xe\u0301", ["A", ...key("BackSpace")]],
    ]) {
      await reset(start);
      await press_keys("0");
      await record("vi_marks", "a", ...keys);
      const [text, place] = [await text_of(), await caret()];
      await reset(start);
      await press_keys("0", "@", "a");
      await wait_text(text).catch(async (error) => { throw new Error(`${name}: ${error.message}, steps ${JSON.stringify(await register("a"))}`); });
      await wait_label("vi_marks", "VIM [N]");
      expect((await caret()) === place, `${name}: the caret is at ${await caret()}, not ${place}`);
    }
  });

  await run_case("the steps hold the keys as pressed, once, and no text.insert, also when they come with no pause", async () => {
    await vim_on("vi_steps", TEXTAREA, "one two");
    await press_keys("q", "a");
    await wait_label("vi_steps", "VIM [N] recording @a");
    await press_keys("c", "w", "a", " ", "b", ...key("BackSpace"), ...key("Left"), "c", ...key("Escape"), "x", "i", "z", ...key("Escape"), "q");
    await wait_label("vi_steps", "VIM [N]");
    await wait_steps("a", [vim("c w"), insert("a <Space> b <Backspace> <ArrowLeft> c"), ESCAPE, vim("x i"), insert("z"), ESCAPE]);
  });

  for (const [kind, html, start, expected] of [
    ["input", '<input id="f">', "one two", "abd one two"],
    ["email", '<input id="f" type="email">', "one@two.org", "abdone@two.org"],
    ["rich", '<div id="f" contenteditable="true"></div>', "one two", "abd one two"],
  ])
    await run_case(`a macro with Backspace and arrows replays in a ${kind} box`, async () => {
      const page = `vi_${kind}`;
      await vim_on(page, html, start);
      await record(page, "b", "i", "a", "c", ...key("BackSpace"), "d", ...key("Left"), "b", ...key("Right"), ...(kind === "email" ? [] : [" "]));
      await wait_text(expected);
      await wait_steps("b", [vim("i"), insert(`a c <Backspace> d <ArrowLeft> b <ArrowRight>${kind === "email" ? "" : " <Space>"}`), ESCAPE]);
      await reset(start);
      await press_keys("0", "@", "b");
      await wait_text(expected);
      await wait_label(page, "VIM [N]");
    });

  await run_case("Enter and Shift-Enter in a rich box break the line again, a count of the macro too", async () => {
    await vim_on("vi_rich_lines", '<div id="f" contenteditable="true"></div>', "<p>end</p>");
    // Into the text of the paragraph: the start of the box is a place before it.
    await press_keys("$", "0");
    await record("vi_rich_lines", "b", "i", "a", ...key("Return"), "b", ...shifted("Return"), "c", ...key("Return"));
    const made = await in_active_tab(`document.getElementById("f").innerHTML`);
    await wait_steps("b", [vim("i"), insert("a <Enter> b <S-Enter> c <Enter>"), ESCAPE]);
    await reset("<p>end</p>");
    await press_keys("$", "0", "@", "b");
    await poll_until("the same paragraphs and line break", async () => (await in_active_tab(`document.getElementById("f").innerHTML`)) === made).catch(async (error) => { throw new Error(`${error.message}: ${await in_active_tab(`document.getElementById("f").innerHTML`)} and not ${made}`); });
    await press_keys("G", "0", "2", "@", "b");
    await poll_until("two more passes", async () => ((await in_active_tab(`document.getElementById("f").innerText`)).match(/c/g) ?? []).length === 3);
    await wait_label("vi_rich_lines", "VIM [N]");
  });

  await run_case("a number typed through text that is no number yet replays as the number", async () => {
    await vim_on("vi_number", '<input id="f" type="number">', "");
    await record("vi_number", "c", "i", ...key("minus"), "3", ".", "5", ...key("BackSpace"), "7");
    await wait_text("-3.7");
    await wait_steps("c", [vim("i"), insert("-3 .5 <Backspace> .7"), ESCAPE]);
    await reset("");
    await press_keys("@", "c");
    await wait_text("-3.7");
  });

  // The fixture's `keys` editors run Backspace, the arrows, an indenting Enter and a closing pair themselves.
  const lines_of = () => in_active_tab("document.body.dataset.doc");
  const wait_lines = (expected) => poll_until(`lines ${JSON.stringify(expected)}`, async () => (await lines_of()) === JSON.stringify(expected)).catch(async (error) => { throw new Error(`${error.message}, they are ${await lines_of()}, steps ${JSON.stringify(await register("d"))}, toast ${await toast_text()}`); });
  for (const kind of ["cm5", "cm6", "ace", "monaco"])
    await run_case(`${kind}: what the editor adds is recorded as text, and the macro lands in the editor's own text`, async () => {
      const page = `vi_editor_${kind}_keys`;
      await end_recording();
      await open_page("editor", page, { new_tab: true });
      await wait_label(page, "INSERT");
      await wait_takes_keys(page);
      await in_active_tab(`document.getElementById("input").focus(); 0`);
      await press_keys(...ALT("n"));
      await wait_label(page, "VIM [N]");
      await record(page, "d", "I", " ", " ", "f", "(", "x", "y", ...key("BackSpace"), ...key("Right"), ";", ...key("Return"), "z", ...key("Left"), "w");
      const made = ["  f(x);", "  wzone two", "three four", "five"];
      await wait_lines(made);
      await wait_steps("d", [vim("I"), insert("<Space> <Space> f () <ArrowLeft> x y <Backspace> <ArrowRight> ; \n <Space> <Space> z <ArrowLeft> w"), ESCAPE]);
      await press_keys("G", "@", "d");
      await wait_lines([...made.slice(0, 3), "  f(x);", "  wzfive"]);
      await wait_label(page, "VIM [N]");
    });

  await run_case("`.` after a replay types the macro's last insert again, and `.` on the page still types the text", async () => {
    await vim_on("vi_dot", TEXTAREA, "one two three");
    await store_macro("e", [vim("c w"), insert("n e w"), ESCAPE]);
    await press_keys("@", "e");
    await wait_text("new two three");
    await wait_label("vi_dot", "VIM [N]");
    await press_keys("w", ".");
    await wait_text("new new three");
    await press_keys("A", "!", ...key("Escape"));
    await wait_label("vi_dot", "VIM [N]");
    await escape();
    await wait_label("vi_dot", "NORMAL");
    await press_keys(".");
    await poll_until("the page's `.` to type the text", async () => (await text_of()).split("!").length === 3);
  });

  await run_case("a page that rewrites the text on input does it once on replay", async () => {
    await vim_on("vi_page", TEXTAREA, "", `document.getElementById("f").addEventListener("input", (event) => { const el = event.target; const at = el.selectionStart; el.value = el.value.toUpperCase().replace(/(?<!-)B/g, "-B"); el.setSelectionRange(at + 1, at + 1); })`);
    await record("vi_page", "f", "i", "a", "b", ...key("BackSpace"), "c");
    const text = await text_of();
    await wait_steps("f", [vim("i"), insert("a b <Backspace> c"), ESCAPE]);
    await reset("");
    await press_keys("@", "f");
    await wait_text(text);
  });

  await run_case("a paste of a register and text put in by the page's own completion are recorded as text, once", async () => {
    await vim_on("vi_paste", TEXTAREA, "word", `document.getElementById("f").addEventListener("keydown", (event) => { if (event.key === "Tab") { event.preventDefault(); event.target.setRangeText("pletion", event.target.selectionStart, event.target.selectionStart, "end"); } })`);
    await press_keys("y", "w");
    await sleep(200);
    await press_keys("q", "g");
    await wait_label("vi_paste", "VIM [N] recording @g");
    await press_keys("A", " ", ...CTRL("r"), '"');
    await wait_text("word word");
    await press_keys(" ", "c", "o", "m", ...key("Tab"), ...key("Escape"));
    await wait_label("vi_paste", "VIM [N] recording @g");
    await press_keys("q");
    await wait_label("vi_paste", "VIM [N]");
    await wait_steps("g", [vim("A"), insert("<Space> word <Space> c o m pletion"), ESCAPE]);
  });

  await run_case("an IME is recorded as the text it leaves", async () => {
    await vim_on("vi_ime", TEXTAREA, "");
    await press_keys("q", "h");
    await wait_label("vi_ime", "VIM [N] recording @h");
    await press_keys("i", "a");
    await wait_text("a");
    await chrome(`(async () => {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const processor = Components.classes["@mozilla.org/text-input-processor;1"].createInstance(Components.interfaces.nsITextInputProcessor);
      if (!processor.beginInputTransaction(win, () => true)) throw new Error("no input transaction");
      for (const text of ["n", "ni", "\\u4f60"]) {
        processor.setPendingCompositionString(text);
        processor.appendClauseToPendingComposition(text.length, processor.ATTR_RAW_CLAUSE);
        processor.setCaretInPendingComposition(text.length);
        processor.flushPendingComposition();
      }
      processor.commitComposition();
      return true;
    })()`);
    await wait_text("a\u4f60");
    await press_keys("b", ...key("Escape"));
    await wait_label("vi_ime", "VIM [N] recording @h");
    await press_keys("q");
    await wait_label("vi_ime", "VIM [N]");
    await wait_steps("h", [vim("i"), insert("a \u4f60 b"), ESCAPE]);
  });

  await run_case("a secret field records none of its keys, and a field with no vim session keeps the text", async () => {
    await vim_on("vi_secret", '<input id="f" autocomplete="cc-number">', "9");
    await record("vi_secret", "i", "i", "1", "2", ...key("BackSpace"), ...key("Left"));
    await wait_steps("i", [vim("i"), ESCAPE]);
    await escape();
    await wait_label("vi_secret", "NORMAL");
    await in_active_tab(`document.body.innerHTML = '<input id="f">'; 0`);
    await press_keys("q", "j");
    await wait_label("vi_secret", "NORMAL recording @j");
    await press_keys("g", "i");
    await wait_label("vi_secret", "INSERT recording @j");
    await press_keys("a", "b", ...key("Escape"));
    await wait_label("vi_secret", "NORMAL recording @j");
    await press_keys("q");
    await poll_until("the plain text step", async () => JSON.stringify((await register("j"))?.filter((step) => step.id !== "page.focus_input")) === JSON.stringify([{ id: "text.insert", args: { text: "ab" } }, ESCAPE])).catch(async (error) => { throw new Error(`${error.message}, it holds ${JSON.stringify(await register("j"))}`); });
  });

  await run_case("Enter goes to the page and submits no form, and the macro stops where nothing came of it or at a Tab", async () => {
    await vim_on("vi_enter", '<form><input id="f"></form>', "", `document.querySelector("form").addEventListener("submit", (event) => { event.preventDefault(); document.body.dataset.submits = Number(document.body.dataset.submits ?? 0) + 1; })`);
    await record("vi_enter", "k", "i", "a", ...key("Return"), "b");
    await wait_text("ab");
    expect((await in_active_tab("document.body.dataset.submits")) === "1", "the user's own Enter did not submit");
    await wait_steps("k", [vim("i"), insert("a <Enter> b"), ESCAPE]);
    await reset("");
    await press_keys("@", "k");
    await wait_toast("Macro stopped at <Enter>");
    expect((await text_of()) === "a" && (await in_active_tab("document.body.dataset.submits")) === "1", `text ${await text_of()}, submits ${await in_active_tab("document.body.dataset.submits")}`);

    await vim_on("vi_chat", TEXTAREA, "", `document.getElementById("f").addEventListener("keydown", (event) => { if (event.key !== "Enter") return; event.preventDefault(); document.body.dataset.sent = (document.body.dataset.sent ?? "") + event.target.value + "|"; event.target.value = ""; })`);
    await record("vi_chat", "k", "i", "a", ...key("Return"), "b");
    await wait_steps("k", [vim("i"), insert("a <Enter> b"), ESCAPE]);
    await reset("");
    await press_keys("@", "k");
    await wait_text("b");
    expect((await in_active_tab("document.body.dataset.sent")) === "a|a|", `sent ${await in_active_tab("document.body.dataset.sent")}`);

    await vim_on("vi_tab", '<input id="f"><input id="g">', "");
    await press_keys("q", "k");
    await wait_label("vi_tab", "VIM [N] recording @k");
    await press_keys("i", "a", ...key("Tab"));
    await wait_label("vi_tab", "INSERT recording @k");
    await escape();
    await wait_label("vi_tab", "NORMAL recording @k");
    await press_keys("q");
    await wait_label("vi_tab", "NORMAL");
    await wait_steps("k", [vim("i"), insert("a <Tab>"), ESCAPE]);
  });

  await run_case("Ctrl-Enter goes to the page with its Ctrl, and one that the page ignores breaks no line and stops nothing", async () => {
    await vim_on("vi_ctrl_enter", TEXTAREA, "", `document.getElementById("f").addEventListener("keydown", (event) => { if (event.key !== "Enter") return; event.preventDefault(); if (event.ctrlKey) event.target.setRangeText("\\n", event.target.selectionStart, event.target.selectionEnd, "end"); else event.target.value = ""; })`);
    await record("vi_ctrl_enter", "k", "i", "a", ...with_ctrl("Return"), "b");
    await wait_text("a\nb");
    await wait_steps("k", [vim("i"), insert("a <C-Enter> b"), ESCAPE]);
    await reset("");
    await press_keys("@", "k");
    await wait_text("a\nb");

    await vim_on("vi_ctrl_enter2", TEXTAREA, "");
    await record("vi_ctrl_enter2", "k", "i", "a", ...with_ctrl("Return"), "b");
    await wait_text("ab");
    await wait_steps("k", [vim("i"), insert("a <C-Enter> b"), ESCAPE]);
    await reset("");
    await press_keys("@", "k");
    await wait_text("ab");
  });

  await run_case("a macro played while another records is one step, also in an editor that makes the edits itself", async () => {
    const own_edits = `document.getElementById("f").addEventListener("beforeinput", (event) => { event.preventDefault(); event.target.setRangeText(event.data ?? "", event.target.selectionStart, event.target.selectionEnd, "end"); })`;
    for (const [page, script] of [["vi_nested", ""], ["vi_nested_own", own_edits]]) {
      await store_macro("r", [vim("A"), insert("m a c")]);
      await vim_on(page, TEXTAREA, "", script);
      await press_keys("q", "s");
      await wait_label(page, "VIM [N] recording @s");
      await press_keys("@", "r");
      await wait_text("mac");
      await sleep(300);
      await press_keys("x");
      await wait_text("macx");
      await escape();
      await wait_label(page, "VIM [N] recording @s");
      await press_keys("q");
      await wait_label(page, "VIM [N]");
      await wait_steps("s", [{ id: "macro.play", args: { reg: "r" } }, insert("x"), ESCAPE]);
      await reset("");
      await press_keys("@", "s");
      await wait_text("macx");
    }
  });

  await run_case("a number deleted to a bare exponent replays as the number", async () => {
    await vim_on("vi_exponent", '<input id="f" type="number">', "1e3");
    await record("vi_exponent", "c", "A", ...key("BackSpace"), "4");
    await wait_text("1e4");
    await reset("1e3");
    await press_keys("@", "c");
    await wait_text("1e4");
  });

  await run_case("a Tab and a function key pressed in the insert while a macro plays reach the page after it", async () => {
    await vim_on("vi_held_page", TEXTAREA, "", `document.body.dataset.keys = ""; document.getElementById("f").addEventListener("keydown", (event) => { if (!event.isTrusted) document.body.dataset.keys += event.key + " "; })`);
    await store_macro("n", [vim("i"), insert("a"), PAUSE, insert("b")]);
    await press_keys("@", "n");
    await wait_text("a");
    await press_keys(...key("Tab"), ...key("F9"), "c");
    await wait_text("abc");
    await poll_until("the page to get both keys", async () => (await in_active_tab("document.body.dataset.keys")) === "Tab F9 ");
  });

  await run_case("a click in the insert is told and left out", async () => {
    await vim_on("vi_click", TEXTAREA, "one two");
    await press_keys("q", "l");
    await wait_label("vi_click", "VIM [N] recording @l");
    await press_keys("A", "a");
    await wait_text("one twoa");
    const [x, y] = await in_active_tab(`(() => { const box = document.getElementById("f").getBoundingClientRect(); return [box.left + 5, box.top + 10]; })()`);
    await chrome(`(async () => {
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      const browser = win.gBrowser.selectedBrowser;
      const box = browser.getBoundingClientRect();
      const at = [(win.mozInnerScreenX + box.left + ${x}) * win.devicePixelRatio, (win.mozInnerScreenY + box.top + ${y}) * win.devicePixelRatio];
      for (const message of [win.windowUtils.NATIVE_MOUSE_MESSAGE_MOVE, win.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_DOWN, win.windowUtils.NATIVE_MOUSE_MESSAGE_BUTTON_UP]) {
        win.windowUtils.sendNativeMouseEvent(at[0], at[1], message, 0, 0, browser, null);
        await new Promise((resolve) => win.setTimeout(resolve, 20));
      }
    })()`);
    await wait_toast("The macro does not record the click");
    await press_keys("b", ...key("Escape"));
    await wait_label("vi_click", "VIM [N] recording @l");
    await press_keys("q");
    await wait_label("vi_click", "VIM [N]");
    await wait_steps("l", [vim("A"), insert("a b"), ESCAPE]);
  });

  await run_case("a field that the page removes or replaces in the insert ends the recording of its keys and the replay", async () => {
    await vim_on("vi_gone", TEXTAREA, "");
    await press_keys("q", "m");
    await wait_label("vi_gone", "VIM [N] recording @m");
    await press_keys("i", "a", "b");
    await wait_text("ab");
    await in_active_tab(`(() => { const next = document.createElement("textarea"); next.id = "f"; document.getElementById("f").replaceWith(next); next.focus(); return 0; })()`);
    await press_keys("c");
    await wait_text("c");
    await escape();
    await wait_label("vi_gone", "NORMAL recording @m");
    await press_keys("q");
    await wait_label("vi_gone", "NORMAL");
    await wait_steps("m", [vim("i"), insert("a b"), ESCAPE]);

    await vim_on("vi_gone2", TEXTAREA, "", `document.getElementById("f").addEventListener("input", (event) => { const next = document.createElement("textarea"); next.id = "f"; event.target.replaceWith(next); next.focus(); }, { once: true })`);
    await store_macro("m", [vim("i"), insert("a b c"), ESCAPE]);
    await press_keys("@", "m");
    await wait_toast("Macro needs Vim editing in a field");
    expect((await text_of()) === "", `the new field got ${await text_of()}`);
  });

  await run_case("keys typed into the insert while a macro plays come after it, in order, with the keys no page event can run", async () => {
    await vim_on("vi_held", TEXTAREA, "");
    await store_macro("n", [vim("i"), insert("a b"), PAUSE, insert("c d")]);
    await press_keys("@", "n");
    await wait_text("ab");
    await press_keys("x", " ", "y", ...key("Left"), "z", ...key("BackSpace"), "w", ...with_ctrl("BackSpace"));
    await sleep(200);
    expect((await text_of()) === "ab", `a key ran during the replay: ${await text_of()}`);
    await wait_text("abcdx wy");
    // The field is the user's again.
    await press_keys("1", ...key("BackSpace"), ...key("BackSpace"), "2");
    await wait_text("abcdx 2y");
    await escape();
    await wait_label("vi_held", "VIM [N]");
  });

  await run_case("keys typed in the insert and in vim mode while a macro plays keep their order", async () => {
    await vim_on("vi_modes", TEXTAREA, "");
    await store_macro("o", [vim("i"), insert("a b"), PAUSE, ESCAPE, PAUSE, vim("A"), insert("c")]);
    await press_keys("@", "o");
    await wait_text("ab");
    await press_keys("1", "2");
    await wait_label("vi_modes", "VIM [N]");
    await press_keys("3", "4");
    await wait_text("abc1234");
    await press_keys("5", ...key("Escape"));
    await wait_text("abc12345");
    await wait_label("vi_modes", "VIM [N]");
  });

  await run_case("Escape stops a macro in the insert and drops the keys typed before it, and a failed macro drops them too", async () => {
    await vim_on("vi_stop", TEXTAREA, "");
    await store_macro("p", [vim("i"), insert("a b"), PAUSE, insert("c d")]);
    await press_keys("@", "p");
    await wait_text("ab");
    await press_keys("x", ...key("BackSpace"), "y", ...key("Escape"));
    await sleep(nothing_ms + 400);
    expect((await text_of()) === "ab", `the stopped replay left ${await text_of()}`);
    expect(label_of("vi_stop") === "VIM [I]", `label ${label_of("vi_stop")}`);
    // No key is stuck: the insert takes keys and Escape again.
    await press_keys("z", ...key("BackSpace"), "w");
    await wait_text("abw");
    await escape();
    await wait_label("vi_stop", "VIM [N]");

    await reset("");
    await store_macro("p", [vim("i"), insert("a b"), PAUSE, insert("<Tab>")]);
    await press_keys("@", "p");
    await wait_text("ab");
    await press_keys("x", ...key("BackSpace"), "y");
    await wait_toast("Macro stopped at <Tab>");
    await sleep(200);
    expect((await text_of()) === "ab", `the failed replay left ${await text_of()}`);
    await press_keys("z", ...key("Escape"));
    await wait_text("abz");
    await wait_label("vi_stop", "VIM [N]");
  });

  await run_case("Back to a page that a macro left takes typing in the insert again", async () => {
    await vim_on("vi_back", TEXTAREA, "one two", "", async (page_id) => {
      const mark = events.length;
      await in_background(`browser.tabs.create({ url: ${JSON.stringify(`${url_of("page", page_id)}&cacheable`)}, active: true }).then(() => true)`);
      await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === page_id, `the content script on ${page_id}`, 6000);
    });
    await store_macro("r", [vim("x"), { id: "open.url", args: { url: `http://127.0.0.1:${slow_server.address().port}/next`, where: "here" } }]);
    await in_active_tab(`addEventListener("pageshow", (event) => { document.body.dataset.back = event.persisted; }); 0`);
    await press_keys("@", "r");
    await poll_until("the next page", async () => (await in_active_tab("document.title")) === "next");
    await sleep(300);
    await in_background(`(async () => { const [tab] = await browser.tabs.query({ active: true, currentWindow: true }); await browser.tabs.goBack(tab.id); })()`);
    await poll_until("the page from the back-forward cache", async () => (await in_active_tab("document.body.dataset.back")) === "true");
    await settle_focus();
    await in_active_tab(`document.getElementById("f").blur(); document.getElementById("f").focus(); 0`);
    await wait_label("vi_back", "INSERT");
    await press_keys(...ALT("n"));
    await wait_label("vi_back", "VIM [N]");
    await press_keys("0", "i", "a", "b", ...with_ctrl("BackSpace"), "c");
    await wait_text("cne two");
  });

  await run_case("keys typed on over the end of a macro all arrive", async () => {
    await vim_on("vi_over", TEXTAREA, "");
    nothing_ms = 400;
    await store_macro("s", [vim("i"), insert("a b"), PAUSE, insert("c")]);
    await press_keys("@", "s");
    await wait_text("ab");
    const letters = [..."defghijklmnopqrstuvwxyz".repeat(4)];
    for (const letter of letters) await press_keys(letter);
    nothing_ms = 1200;
    await wait_text(`abc${letters.join("")}`);
  });

  await run_case("a plain field takes every key at once while a macro plays that edited in vim mode before", async () => {
    await vim_on("vi_plain", TEXTAREA, "one");
    await store_macro("t", [vim("x"), ESCAPE, { id: "page.focus_input", args: {} }, PAUSE]);
    await press_keys("@", "t");
    await wait_text("ne");
    await wait_label("vi_plain", "INSERT");
    await press_keys(...with_ctrl("End"), "x", "y", ...key("BackSpace"), "z");
    await wait_text("nexz");
  });

  await run_case("an Enter held for the insert reaches the page once", async () => {
    await vim_on("vi_enter_once", '<input id="f">', "", `document.getElementById("f").addEventListener("keydown", (event) => { if (event.key === "Enter") document.body.dataset.enters = Number(document.body.dataset.enters ?? 0) + 1; })`);
    await store_macro("u", [vim("i"), insert("a"), PAUSE, insert("b")]);
    await press_keys("@", "u");
    await wait_text("a");
    await press_keys(...key("Return"), "c");
    await wait_text("abc");
    expect((await in_active_tab("document.body.dataset.enters")) === "1", `the page got ${await in_active_tab("document.body.dataset.enters")}`);
  });
}
