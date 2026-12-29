// One u after a macro replay takes back all that the replay did in a field, and one Ctrl+R brings it back, in every kind of field. Also the ends of a replay: failed, stopped, or left with the page, and the keys the user types right after it.
import { createServer } from "node:http";
import { ALT, CTRL } from "./harness.mjs";

export const areas = ["keys", "bundles", "vim"];

export async function run_cases({ run_case, open_page, press_keys, in_active_tab, in_background, url_of, wait_event, wait_takes_keys, poll_until, events, sleep, settle_focus, expect, on_teardown, wait_reinject_report }) {
  const label_of = (page_id) => events.filter((event) => event.type === "indicator" && event.page_id === page_id).at(-1)?.label;
  const wait_label = (page_id, label) => poll_until(`${label} on ${page_id}`, async () => label_of(page_id) === label).catch(async (error) => { throw new Error(`${error.message}, label ${label_of(page_id)}, toast ${await toast_text()}`); });
  const text_of = (id = "f") => in_active_tab(`(() => { const el = document.getElementById(${JSON.stringify(id)}); return el.value ?? el.innerText; })()`);
  const wait_text = (expected, id = "f") => poll_until(`${id} to hold ${JSON.stringify(expected)}`, async () => (await text_of(id)) === expected).catch(async (error) => { throw new Error(`${error.message}, it holds ${JSON.stringify(await text_of(id))}, toast ${await toast_text()}`); });
  const lines_of = () => in_active_tab("document.body.dataset.doc");
  const wait_lines = (expected) => poll_until(`lines ${expected}`, async () => (await lines_of()) === expected).catch(async (error) => { throw new Error(`${error.message}, they are ${await lines_of()}, toast ${await toast_text()}`); });
  // The toast text sits in a closed shadow root, which the extension's own world can read.
  const toast_text = () => in_active_tab(`[...document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")?.textContent).find(Boolean) ?? ""`);
  const wait_toast = (text) => poll_until(`the toast ${text}`, async () => (await toast_text()).includes(text));
  const vim = (keys) => ({ id: "vim.keys", args: { mode: "vim", keys } });
  const insert = (keys) => ({ id: "vim.keys", args: { mode: "insert", keys } });
  const ESCAPE = { id: "mode.escape", args: {} };
  const FOCUS_INPUT = { id: "page.focus_input", args: {} };
  const play = (reg, count) => ({ id: "macro.play", args: { reg, count } });
  const store_macro = (name, steps) => in_background(`browser.storage.local.set({ ${JSON.stringify(`desertfox_register_${name}`)}: ${JSON.stringify(steps)} })`);
  const key = (name) => ["-k", name];
  const redo = () => press_keys(...CTRL("r"));
  const TEXTAREA = '<textarea id="f" rows="6" cols="40"></textarea>';

  // Keeps a replay waiting: the load answers 204 after a pause, so the page stays.
  let nothing_ms = 800;
  const slow_server = createServer((request, response) => {
    if (request.url === "/next") return void (response.writeHead(200, { "content-type": "text/html" }), response.end("<!doctype html><title>next</title><p>next</p>"));
    setTimeout(() => (response.writeHead(204), response.end()), nothing_ms);
  });
  await new Promise((resolve) => slow_server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => (slow_server.closeAllConnections(), slow_server.close(resolve))));
  const open_url = (path) => ({ id: "open.url", args: { url: `http://127.0.0.1:${slow_server.address().port}${path}`, where: "here" } });
  const PAUSE = open_url("/nothing");

  const enter_vim = async (page_id) => {
    await wait_label(page_id, "INSERT");
    await press_keys(...ALT("n"));
    await wait_label(page_id, "VIM [N]");
  };
  const open_new_tab = (page_id) => open_page("page", page_id, { new_tab: true });
  // A page with the field `f`, in vim mode with the caret at the start of its text.
  async function vim_on(page_id, html, value = "", script = "", open = open_new_tab) {
    await open(page_id);
    await settle_focus();
    await wait_takes_keys(page_id);
    await in_active_tab(`document.body.innerHTML = ${JSON.stringify(html)}; { const el = document.getElementById("f"); if ("value" in el) el.value = ${JSON.stringify(value)}; else el.innerHTML = ${JSON.stringify(value)}; el.focus(); } ${script}; 0`);
    await enter_vim(page_id);
    await press_keys("0");
  }

  for (const [kind, html, start, cut] of [
    ["textarea", TEXTAREA, "one two three", "ne two three"],
    ["input", '<input id="f">', "one two three", "ne two three"],
    ["email", '<input id="f" type="email">', "one@two.three", "ne@two.three"],
    ["rich", '<div id="f" contenteditable="true"></div>', "one two three", "ne two three"],
  ])
    await run_case(`${kind}: one u takes back a macro with its count and its insert keys, one Ctrl+R brings it back, and the edit before it stays apart`, async () => {
      const page = `vu_${kind}`;
      await store_macro("a", [vim("x i"), insert("a b <Backspace> <ArrowLeft> x"), ESCAPE]);
      await vim_on(page, html, start);
      await press_keys("x");
      await wait_text(cut);
      await press_keys("2", "@", "a");
      const text = `xaa${cut.slice(1)}`;
      await wait_text(text);
      await wait_label(page, "VIM [N]");
      await sleep(200);
      for (const _ of [1, 2]) {
        await press_keys("u");
        await wait_text(cut);
        await redo();
        await wait_text(text);
      }
      await press_keys("u", "u");
      await wait_text(start);
    });

  await run_case("number: one u and one Ctrl+R walk a macro that types through text that is no number", async () => {
    await store_macro("a", [vim("$ x i"), insert("7 <Backspace> 3 5"), ESCAPE]);
    await vim_on("vu_number", '<input id="f" type="number">', "120");
    await press_keys("@", "a");
    await wait_text("1352");
    await sleep(200);
    await press_keys("u");
    await wait_text("120");
    await redo();
    await wait_text("1352");
  });

  await run_case("rich: a macro that breaks lines goes back to the same markup, and the user's bold stays", async () => {
    await store_macro("a", [vim("$ i"), insert("a <Enter> b <S-Enter> c"), ESCAPE, vim("x")]);
    await vim_on("vu_rich_lines", '<div id="f" contenteditable="true"></div>', "<p>one <b>two</b> end</p>");
    const html = () => in_active_tab(`document.getElementById("f").innerHTML`);
    await press_keys("$");
    await press_keys("@", "a");
    await poll_until("the lines", async () => (await html()).split("<p>").length === 3);
    await wait_label("vu_rich_lines", "VIM [N]");
    await sleep(300);
    const made = await html();
    await press_keys("u");
    await poll_until("the markup from before", async () => (await html()) === "<p>one <b>two</b> end</p>").catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
    await redo();
    await poll_until("the markup of the macro", async () => (await html()) === made).catch(async (error) => { throw new Error(`${error.message}: ${await html()} and not ${made}`); });
  });

  // The rich stand-in keeps edits close in time as one entry, as ProseMirror does within 500 ms, so there the edit before the macro would join it. `split` starts an entry for each paragraph.
  for (const page of ["rich_model_macro", "rich_model_split_merged_macro", "vi_editor_cm5", "vi_editor_cm6", "vi_editor_ace", "vi_editor_monaco"])
    await run_case(`${page}: one u and one Ctrl+R walk a macro in the history of the editor`, async () => {
      const is_editor = page.startsWith("vi_editor");
      await store_macro("a", [vim("x i"), insert("a b <Backspace> <ArrowLeft> x"), ESCAPE, vim("j x")]);
      await open_page(is_editor ? "editor" : "rich", page, { new_tab: true });
      await wait_label(page, "INSERT");
      await wait_takes_keys(page);
      await in_active_tab(`document.getElementById("${is_editor ? "input" : "box"}").focus(); 0`);
      await enter_vim(page);
      const start = await lines_of();
      if (page !== "rich_model_macro") {
        await press_keys("G", "x");
        await wait_lines(JSON.stringify(["one two", "three four", "ive"]));
      }
      const before = await lines_of();
      await press_keys("g", "g", "0", "@", "a");
      await poll_until("the macro to end", async () => (await lines_of()).includes('"xane two","'));
      await wait_label(page, "VIM [N]");
      await sleep(300);
      const made = await lines_of();
      for (const _ of [1, 2]) {
        await press_keys("u");
        await wait_lines(before);
        await redo();
        await wait_lines(made);
      }
      await press_keys("u", "u");
      await wait_lines(start);
    });

  await run_case("an Enter that the page turns into a list item, as the macro's first edit, goes with the same u", async () => {
    await store_macro("a", [vim("A"), insert("<Enter> b"), ESCAPE]);
    // In the page's own world: an edit that the extension's world makes would fire `beforeinput`.
    await vim_on("vu_page_enter", TEXTAREA, "- one", `window.eval('document.getElementById("f").addEventListener("keydown", (event) => { if (event.key !== "Enter") return; event.preventDefault(); document.execCommand("insertText", false, "\\\\n- "); })')`);
    await press_keys("x");
    await wait_text(" one");
    await press_keys("@", "a");
    await wait_text(" one\n- b");
    await wait_label("vu_page_enter", "VIM [N]");
    await sleep(200);
    await press_keys("u");
    await wait_text(" one");
    await press_keys("u");
    await wait_text("- one");
  });

  await run_case("macros started right after each other are one undo each", async () => {
    await store_macro("a", [vim("x x")]);
    await vim_on("vu_fast", TEXTAREA, "abcdefghi");
    await press_keys("@", "a", "@", "a", "@", "@", "x");
    await wait_text("hi");
    for (const text of ["ghi", "efghi", "cdefghi", "abcdefghi"]) {
      await press_keys("u");
      await wait_text(text);
    }
  });

  await run_case("a nested macro and a u in the macro are part of the one undo", async () => {
    await store_macro("b", [vim("x x u")]);
    await store_macro("a", [vim("A"), insert("!"), ESCAPE, vim("0"), play("b", 2), vim("x")]);
    await vim_on("vu_nested", TEXTAREA, "abcdefgh");
    await press_keys("x", "@", "a");
    await wait_text("efgh!");
    await sleep(200);
    await press_keys("u");
    await wait_text("bcdefgh");
    await redo();
    await wait_text("efgh!");
    await press_keys("u", "u");
    await wait_text("abcdefgh");
  });

  await run_case("a macro that only presses u is taken back too", async () => {
    await store_macro("a", [vim("u")]);
    await vim_on("vu_only_undo", TEXTAREA, "abcd");
    await press_keys("x", "x");
    await wait_text("cd");
    await press_keys("@", "a");
    await wait_text("bcd");
    await sleep(200);
    await press_keys("u");
    await wait_text("cd");
    await press_keys("u", "u");
    await wait_text("abcd");
  });

  await run_case("text that shows again in the middle of the macro does not stop the undo", async () => {
    await store_macro("a", [vim("i"), insert("a <Backspace> b"), ESCAPE]);
    await vim_on("vu_same", TEXTAREA, "abcd");
    await press_keys("x", "@", "a");
    await wait_text("bbcd");
    await sleep(200);
    await press_keys("u");
    await wait_text("bcd");
    await press_keys("u");
    await wait_text("abcd");
  });

  await run_case("a macro that fails, and one that Escape stops, are one undo for the part they did", async () => {
    await store_macro("a", [vim("x x f Q x")]);
    await vim_on("vu_failed", TEXTAREA, "abcdef");
    await press_keys("@", "a");
    await wait_text("cdef");
    await sleep(200);
    await press_keys("u");
    await wait_text("abcdef");
    await store_macro("a", [vim("x x"), PAUSE, vim("x")]);
    await press_keys("@", "a");
    await wait_text("cdef");
    await press_keys(...key("Escape"));
    await sleep(nothing_ms + 300);
    await wait_text("cdef");
    await press_keys("u");
    await wait_text("abcdef");
  });

  await run_case("keys typed while the macro plays are the user's own undo, in vim mode and in an insert the macro leaves open", async () => {
    await store_macro("a", [vim("x x"), PAUSE, vim("x")]);
    await vim_on("vu_held", TEXTAREA, "abcdefgh");
    await press_keys("@", "a");
    await wait_text("cdefgh");
    await press_keys("x", "x");
    await wait_text("fgh");
    await press_keys("u");
    await wait_text("efgh");
    await press_keys("u");
    await wait_text("defgh");
    await press_keys("u");
    await wait_text("abcdefgh");
    await store_macro("a", [vim("x i"), insert("1 <ArrowLeft> 2"), PAUSE, insert("3")]);
    await press_keys("@", "a");
    await wait_text("21bcdefgh");
    await press_keys("4", ...key("BackSpace"), "5");
    await wait_text("2351bcdefgh");
    await press_keys("6", ...key("Escape"));
    await wait_label("vu_held", "VIM [N]");
    await wait_text("23561bcdefgh");
    await press_keys("u");
    await wait_text("231bcdefgh");
    await press_keys("u");
    await wait_text("abcdefgh");
  });

  await run_case("a macro that moves through two fields leaves one undo in each, in an email field too", async () => {
    // `page.focus_input` takes the first field, so the page puts the other one first as the macro leaves this one.
    await store_macro("a", [vim("x x"), ESCAPE, FOCUS_INPUT, { id: "vim.enter", args: {} }, vim("0 x x x")]);
    await vim_on("vu_fields", '<input id="f" type="email"><textarea id="g">abcdef</textarea>', "one@two.org", `document.getElementById("f").addEventListener("blur", () => document.body.prepend(document.getElementById("g")), { once: true })`);
    await press_keys("@", "a");
    await wait_text("def", "g");
    await wait_text("e@two.org");
    await sleep(200);
    await press_keys("u");
    await wait_text("abcdef", "g");
    await wait_text("e@two.org");
    await in_active_tab(`document.getElementById("f").focus(); 0`);
    await enter_vim("vu_fields");
    await press_keys("u");
    await wait_text("one@two.org");
    await redo();
    await wait_text("e@two.org");
    await wait_text("abcdef", "g");
  });

  for (const [name, keys] of [["macro", ["@", "a"]], ["command", ["2", "x"]]])
    await run_case(`rich: u of a ${name} leaves a bold made right before it, and the next u takes the bold`, async () => {
      await store_macro("a", [vim("x x")]);
      await vim_on(`vu_rich_bold_${name}`, '<div id="f" contenteditable="true"></div>', "<p>abcdef</p>");
      const html = () => in_active_tab(`document.getElementById("f").innerHTML`);
      const wait_html = async (expected) => {
        const wait = () => poll_until(expected, async () => (await html()) === expected).catch(async (error) => { throw new Error(`${error.message}: ${await html()}`); });
        await wait();
        await sleep(200);
        await wait();
      };
      await press_keys("x");
      await wait_html("<p>bcdef</p>");
      await in_active_tab(`{ const text = document.getElementById("f").firstChild.firstChild; getSelection().setBaseAndExtent(text, 3, text, 5); document.execCommand("bold"); getSelection().collapse(document.getElementById("f").firstChild.firstChild, 0); } 0`);
      await wait_html("<p>bcd<b>ef</b></p>");
      await press_keys(...keys);
      await wait_html("<p>d<b>ef</b></p>");
      await press_keys("u");
      await wait_html("<p>bcd<b>ef</b></p>");
      await redo();
      await wait_html("<p>d<b>ef</b></p>");
      await press_keys("u");
      await wait_html("<p>bcd<b>ef</b></p>");
      await press_keys("u");
      await wait_html("<p>bcdef</p>");
      await press_keys("u");
      await wait_html("<p>abcdef</p>");
    });

  // `yyjVjp` over `two` and `x` is a put that Firefox lands otherwise, so vim mode takes it back. The count and the outer macro never get to their next round.
  for (const [name, steps, keys] of [["a macro", [vim("x y y j V j p")], ["@", "a"]], ["a counted macro", [vim("x y y j V j p")], ["3", "@", "a"]], ["a nested macro", [vim("x"), play("b", 1), vim("x")], ["@", "a"]]])
    await run_case(`rich: Ctrl+R after ${name} does not land a put that was refused in it, and one u takes the rest back`, async () => {
      const page = `vu_rich_refused_${name.split(" ")[1]}`;
      const start = "<p>one<br>two</p><p>x</p><p>y</p>";
      const made = "<p>ne<br>two</p><p>x</p><p>y</p>";
      const html = () => in_active_tab(`document.getElementById("f").innerHTML`);
      const wait_html = (expected) => poll_until(expected, async () => (await html()) === expected).catch(async (error) => { throw new Error(`${error.message}: ${await html()}, toast ${await toast_text()}`); });
      await store_macro("a", steps);
      await store_macro("b", [vim("y y j V j p")]);
      await vim_on(page, '<div id="f" contenteditable="true"></div>', start);
      await press_keys(...keys);
      await wait_toast("The field changed the edit");
      await wait_html(made);
      await sleep(200);
      await redo();
      await wait_toast("Nothing to redo");
      await wait_html(made);
      await press_keys("u");
      await wait_html(start);
      await redo();
      await wait_html(made);
      await redo();
      await sleep(200);
      await wait_html(made);
    });

  await run_case("rich: after an edit in another box, u of a macro refuses until that edit is undone there, and then takes the whole macro", async () => {
    const page = "vu_rich_two";
    await store_macro("a", [vim("x x x")]);
    await vim_on(page, '<div id="f" contenteditable="true"></div><div id="g" contenteditable="true">xyz</div>', "abcdef");
    const go = async (id) => {
      await in_active_tab(`document.activeElement.blur(); document.getElementById("${id}").focus(); 0`);
      await enter_vim(page);
      await press_keys("0");
    };
    const u_to = async (text, other) => {
      await press_keys("u");
      await wait_text(text);
      await wait_text(other, "g");
      await sleep(200);
      expect((await text_of()) === text && (await text_of("g")) === other, `u went on to ${await text_of()}, ${await text_of("g")}`);
    };
    await press_keys("@", "a");
    await wait_text("def");
    await sleep(200);
    await go("g");
    await press_keys("x", "x");
    await wait_text("z", "g");
    await go("f");
    await u_to("def", "z");
    await wait_toast("Edits in another box are in the way");
    await go("g");
    await u_to("def", "yz");
    await u_to("def", "xyz");
    await go("f");
    await u_to("abcdef", "xyz");
    await redo();
    await wait_text("def");
  });

  await run_case("rich: after typing in an editor with a history of its own, u types the text from before a macro back, and Ctrl+R the text after it", async () => {
    const page = "vu_rich_beside_editor";
    await store_macro("a", [vim("x x x")]);
    await vim_on(page, '<div id="f" contenteditable="true"></div><div id="g" class="ProseMirror" contenteditable="true">xyz</div>', "abcdef");
    await press_keys("@", "a");
    await wait_text("def");
    await sleep(200);
    await in_active_tab(`document.activeElement.blur(); document.getElementById("g").focus(); document.execCommand("insertText", false, "new"); 0`);
    await in_active_tab(`document.activeElement.blur(); document.getElementById("f").focus(); 0`);
    await enter_vim(page);
    for (const _ of [1, 2]) {
      await press_keys("u");
      await wait_text("abcdef");
      await sleep(200);
      expect((await text_of()) === "abcdef", `u went on to ${await text_of()}`);
      await redo();
      await wait_text("def");
    }
    expect((await text_of("g")).includes("new"), `the editor shows ${await text_of("g")}`);
  });

  await run_case("rich: a macro over two boxes is one u in each, in the order the macro edited them", async () => {
    const page = "vu_rich_over_two";
    // `page.focus_input` takes the first field, so the page puts the other one first as the macro leaves this one.
    await store_macro("a", [vim("x x"), ESCAPE, FOCUS_INPUT, { id: "vim.enter", args: {} }, vim("0 x x x")]);
    await vim_on(page, '<div id="f" contenteditable="true"></div><div id="g" contenteditable="true">uvwxyz</div>', "abcdef", `document.getElementById("f").addEventListener("blur", () => document.body.prepend(document.getElementById("g")), { once: true })`);
    const go = async (id) => {
      await in_active_tab(`document.activeElement.blur(); document.getElementById("${id}").focus(); 0`);
      await enter_vim(page);
    };
    const texts = async (f, g) => {
      await wait_text(f);
      await wait_text(g, "g");
      await sleep(200);
      expect((await text_of()) === f && (await text_of("g")) === g, `the key went on to ${await text_of()}, ${await text_of("g")}`);
    };
    await press_keys("@", "a");
    await texts("cdef", "xyz");
    await go("f");
    await press_keys("u");
    await wait_toast("Edits in another box are in the way");
    await texts("cdef", "xyz");
    await go("g");
    await press_keys("u");
    await texts("cdef", "uvwxyz");
    await go("f");
    await press_keys("u");
    await texts("abcdef", "uvwxyz");
    await redo();
    await texts("cdef", "uvwxyz");
  });

  await run_case("text that the macro typed before vim mode goes with the same u", async () => {
    await store_macro("a", [FOCUS_INPUT, { id: "text.insert", args: { text: "hey " } }, { id: "vim.enter", args: {} }, vim("0 x")]);
    await vim_on("vu_plain_text", TEXTAREA, "");
    await press_keys(...key("Escape"));
    await wait_label("vu_plain_text", "NORMAL");
    await press_keys("@", "a");
    await wait_text("ey ");
    await wait_label("vu_plain_text", "VIM [N]");
    await sleep(200);
    await press_keys("u");
    await wait_text("");
    await redo();
    await wait_text("ey ");
  });

  await run_case("a page that writes the value during the macro gets the text from before it", async () => {
    await store_macro("a", [vim("x i"), insert("a b"), ESCAPE, vim("$ x")]);
    await vim_on("vu_rewrite", TEXTAREA, "ONE TWO", `document.getElementById("f").addEventListener("input", (event) => { const el = event.target; const at = el.selectionStart; const text = el.value.toUpperCase(); if (text !== el.value) { el.value = text; el.setSelectionRange(at, at); } })`);
    await press_keys("@", "a");
    await wait_text("ABNE TW");
    await sleep(200);
    await press_keys("u");
    await wait_text("ONE TWO");
    await press_keys("u");
    await wait_toast("Nothing to undo");
    await wait_text("ONE TWO");
    await redo();
    await wait_text("ABNE TW");
  });

  await run_case("a page that fills the field during the undo of a macro gets the text from before it, and Ctrl+R the text after it", async () => {
    await store_macro("a", [vim("x x")]);
    // The page writes a text of its own at the first undo and at the first redo, which clears the history both times.
    await vim_on("vu_filled", TEXTAREA, "abcdef", `{ const field = document.getElementById("f"); let fills = 1; field.addEventListener("input", (event) => { if (fills > 0 && event.inputType.startsWith("history")) { fills--; field.value = "0"; } }); addEventListener("fill-again", () => (fills = 1)); }`);
    await press_keys("@", "a");
    await wait_text("cdef");
    await sleep(200);
    await press_keys("u");
    await wait_text("abcdef");
    await press_keys("u");
    await wait_toast("Nothing to undo");
    await wait_text("abcdef");
    await in_active_tab(`dispatchEvent(new Event("fill-again")); 0`);
    await redo();
    await wait_text("cdef");
    await press_keys("u");
    await wait_text("abcdef");
  });

  await run_case("a password field takes the macro back in one u, and an edit after it ends that", async () => {
    await store_macro("a", [vim("x x x")]);
    await vim_on("vu_secret", '<input id="f" type="password">', "abcdefgh");
    await press_keys("@", "a");
    await wait_text("defgh");
    await sleep(200);
    await press_keys("u");
    await wait_text("abcdefgh");
    await redo();
    await wait_text("defgh");
    await press_keys("u");
    await wait_text("abcdefgh");
    await press_keys("u");
    await wait_toast("Nothing to undo");
    expect((await text_of()) === "abcdefgh", `the second u brought ${await text_of()}`);
    await redo();
    await wait_text("defgh");
    await press_keys("x");
    await wait_text("efgh");
    await press_keys("u");
    await wait_text("defgh");
    await press_keys("u");
    await wait_text("cdefgh");
  });

  await run_case("Back to a page that the macro left starts no undo of the replay, and the user's edits there are their own", async () => {
    await store_macro("a", [vim("x x"), open_url("/next")]);
    await vim_on("vu_back", TEXTAREA, "abcdefgh", "", async (page_id) => {
      const mark = events.length;
      await in_background(`browser.tabs.create({ url: ${JSON.stringify(`${url_of("page", page_id)}&cacheable`)}, active: true }).then(() => true)`);
      await wait_event(mark, (event) => event.type === "tree_read" && event.page_id === page_id, `the content script on ${page_id}`, 6000);
    });
    await in_active_tab(`addEventListener("pageshow", (event) => { document.body.dataset.back = event.persisted; }); 0`);
    await press_keys("@", "a");
    await poll_until("the next page", async () => (await in_active_tab("document.title")) === "next");
    await sleep(300);
    await in_background(`(async () => { const [tab] = await browser.tabs.query({ active: true, currentWindow: true }); await browser.tabs.goBack(tab.id); })()`);
    await poll_until("the page from the back-forward cache", async () => (await in_active_tab("document.body.dataset.back")) === "true");
    await settle_focus();
    await in_active_tab(`document.getElementById("f").blur(); document.getElementById("f").focus(); 0`);
    await enter_vim("vu_back");
    await press_keys("0", "x", "x");
    await wait_text("efgh");
    await press_keys("u");
    await wait_text("defgh");
    await press_keys("u");
    await wait_text("cdefgh");
    await press_keys("u");
    await wait_text("abcdefgh");
  });

  // Where a replay is cut off from outside, the field must take keys again and the part that ran must be one undo.
  const active_tab_id = () => in_background("browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)");
  const show_tab = (tab_id) => in_background(`browser.tabs.update(${tab_id}, { active: true }).then(() => true)`);
  const refocus = () => in_active_tab(`document.getElementById("f").blur(); document.getElementById("f").focus(); 0`);

  for (const [where, macro, before_switch] of [
    ["vim mode", [vim("x x"), PAUSE, vim("x")], "cdefgh"],
    ["an insert", [vim("x i"), insert("1 2"), PAUSE, insert("3")], "12bcdefgh"],
  ])
    await run_case(`a switch to another tab in the middle of a macro in ${where} stops it there, and the field takes keys again with the part it did as one undo`, async () => {
      const page = `vu_switch_${where.split(" ").at(-1)}`;
      await open_page("page", `${page}_other`, { new_tab: true });
      await settle_focus();
      await in_active_tab(`document.body.innerHTML = '<textarea id="f">other</textarea>'; 0`);
      const other = await active_tab_id();
      await store_macro("a", macro);
      await vim_on(page, TEXTAREA, "abcdefgh");
      const first = await active_tab_id();
      await press_keys("@", "a");
      await wait_text(before_switch);
      await show_tab(other);
      await wait_toast("needs");
      expect((await text_of()) === "other", `the macro wrote ${await text_of()} in the other tab`);
      await show_tab(first);
      await settle_focus();
      await wait_text(before_switch);
      await refocus();
      await enter_vim(page);
      await press_keys("0", "x");
      await wait_text(before_switch.slice(1));
      await press_keys("u");
      await wait_text(before_switch);
      await press_keys("u");
      await wait_text("abcdefgh");
      await press_keys("i", "z");
      await wait_text("zabcdefgh");
    });

  await run_case("a tab closed in the middle of a macro ends it, and the next macro plays in another tab", async () => {
    await vim_on("vu_close_next", TEXTAREA, "abcdefgh");
    const next = await active_tab_id();
    await store_macro("a", [vim("x x"), PAUSE, vim("x")]);
    await vim_on("vu_close", TEXTAREA, "abcdefgh");
    const closed = await active_tab_id();
    await press_keys("@", "a");
    await wait_text("cdefgh");
    await in_background(`browser.tabs.update(${next}, { active: true }).then(() => browser.tabs.remove(${closed})).then(() => true)`);
    await sleep(nothing_ms + 400);
    await settle_focus();
    await refocus();
    await enter_vim("vu_close_next");
    await press_keys("0");
    const start = await text_of();
    expect(start === "abcdefgh", `the macro went on in the other tab: ${start}`);
    await store_macro("a", [vim("x x")]);
    await press_keys("@", "a");
    await wait_text("cdefgh");
    await sleep(200);
    await press_keys("u");
    await wait_text("abcdefgh");
  });

  for (const [where, macro, before_reload] of [
    ["vim mode", [vim("x x"), PAUSE, vim("x")], "cdefgh"],
    ["an insert", [vim("x i"), insert("1 2"), PAUSE, insert("3")], "12bcdefgh"],
  ])
    await run_case(`a reload of DesertFox in the middle of a macro in ${where} ends it, and the field takes keys and macros again`, async () => {
      const page = `vu_reload_${where.split(" ").at(-1)}`;
      await store_macro("a", macro);
      await vim_on(page, TEXTAREA, "abcdefgh");
      await press_keys("@", "a");
      await wait_text(before_reload);
      await press_keys("q");
      await in_background(`browser.storage.local.remove("desertfox_reinject_report").then(() => browser.storage.local.set({ desertfox_reload_pending: Date.now() })).then(() => setTimeout(() => browser.runtime.reload(), 0))`);
      await wait_reinject_report();
      await sleep(nothing_ms);
      await wait_text(before_reload);
      await settle_focus();
      await refocus();
      await press_keys("z");
      await poll_until("a typed key in the field", async () => (await text_of()).includes("z"));
      await enter_vim(page);
      await press_keys("0", "D");
      await wait_text("");
      await press_keys("i", "a", "b", "c", ...key("Escape"), "0");
      await wait_text("abc");
      await store_macro("a", [vim("x x")]);
      await press_keys("@", "a");
      await wait_text("c");
      await sleep(200);
      await press_keys("u");
      await wait_text("abc");
    });
}
