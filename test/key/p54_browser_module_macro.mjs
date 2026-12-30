// Macro recording on a page the browser module serves (about:preferences): qa starts the recording through the module's key path, the steps the router runs are kept, q stops it, and @a replays them.
// A key the module takes itself (J, a native command) reaches the macro through the module's `macro.step`, in the order typed, and a held key records once.
// A replay on such a page runs the module's steps through its `macro.replay_step`, in order with the router's steps.
// The last cases are macros of vim mode in the text fields of a locked page that runs DesertFox's page code: a blob: page and the PDF viewer.
import { createServer } from "node:http";
import { ALT, CTRL } from "./harness.mjs";
import { make_linked_pdf, module_steps, read_state } from "./browser_module_steps.mjs";

export const areas = ["keys", "tabs", "vim", "module"];

const STATE_KEY = "desertfox_browser_module_state";
const W = `Services.wm.getMostRecentWindow("navigator:browser")`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, send_keys, in_background, on_teardown, run_line, sleep, wait_reinject_report } = context;
  const steps = module_steps(context);
  const { chrome, session_value, open_tab, focus_page, home, watch_switches, switch_count, in_selected_page, close_selected_tab } = steps;

  const selected_index = () => chrome(`(async () => ${W}.gBrowser.tabContainer.selectedIndex)()`);
  const select_index = (index) => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[${index}]; })()`);
  const recording = () => in_background(`browser.storage.session.get("desertfox_macro_recording").then((items) => items.desertfox_macro_recording?.register ?? null)`);
  const macro_a = () => in_background(`browser.storage.local.get("desertfox_register_a").then((items) => items.desertfox_register_a ?? null)`);
  const tree_q = async () => (await session_value(STATE_KEY))?.tree?.children?.q;

  // A failed wait must not leave a recording on for the pieces after this one.
  on_teardown(() => in_background(`browser.storage.session.remove(["desertfox_macro_recording", "desertfox_private_macro_recording"])`));

  await setup("turn the module on, with the tree in its state", async () => {
    await steps.turn_on_module();
    // An older macro in register a would pass the wait for the new one.
    await in_background(`browser.storage.local.remove("desertfox_register_a")`);
    await poll_until("the state to hold the record key", async () => typeof (await tree_q()) === "object");
  });

  // Starts a recording into `register` on the selected tab and waits for the module's tree to say so.
  const start_recording = async (register) => {
    // The macro of the case before would pass the wait for this one.
    await in_background(`browser.storage.local.remove("desertfox_register_${register}")`);
    await press_keys("q", register);
    await poll_until(`the recording into ${register}`, async () => (await recording()) === register);
    await poll_until("the stop key in the state's tree", async () => (await tree_q()) === "forward");
    await poll_until("the tree to ask for the module's keys", async () => (await session_value(STATE_KEY))?.tree?.records_keys === true);
  };
  const stop_recording = async () => {
    await press_keys("q");
    await poll_until("q to end the recording", async () => (await recording()) === null);
    await poll_until("the record key back in the state's tree", async () => typeof (await tree_q()) === "object");
    // The recording ends before the register is written, so wait for the macro.
    await poll_until("the macro in register a", async () => Array.isArray(await macro_a()));
    return macro_a();
  };

  await run_case("on about:preferences: qa records gt and J in the order typed, q stops, @a replays both", async () => {
    await home("bmm_macro");
    for (const url of ["about:preferences", "about:robots", "about:robots", "about:robots"]) await open_tab(url);
    await select_index(1);
    await focus_page();
    await start_recording("a");
    // gt is forwarded to the router and J is the module's own command. Typed back to back, they must keep their order.
    await press_keys("g", "t", "J");
    await poll_until("gt and J to select tab 3", async () => (await selected_index()) === 3);
    await focus_page();
    const macro = await stop_recording();
    expect(JSON.stringify(macro.map((step) => step.id)) === JSON.stringify(["tab.goto", "tab.next"]), `the macro holds ${JSON.stringify(macro)}, not gt then J`);

    await select_index(1);
    await focus_page();
    await press_keys("@", "a");
    await poll_until("@a to replay gt and J", async () => (await selected_index()) === 3);
    await context.sleep(500);
    expect((await selected_index()) === 3, `the replay left tab ${await selected_index()}, not tab 3`);
  });

  await run_case("on about:preferences: qa 3J q records one tab.next with the count, and @a replays it as one switch each time", async () => {
    await home("bmm_macro_count");
    for (const url of ["about:preferences", "about:robots", "about:robots", "about:robots"]) await open_tab(url);
    await select_index(1);
    await focus_page();
    await start_recording("a");
    await watch_switches();
    await press_keys("3", "J");
    await poll_until("3J to select tab 4", async () => (await selected_index()) === 4);
    await context.sleep(300);
    expect((await switch_count()) === 1, `3J switched ${await switch_count()} times while recording`);
    await select_index(1);
    await focus_page();
    const macro = await stop_recording();
    expect(macro.length === 1 && macro[0].id === "tab.next" && macro[0].count === 3, `the macro holds ${JSON.stringify(macro)}, not one tab.next with count 3`);

    for (const run of [1, 2]) {
      await select_index(1);
      await focus_page();
      await watch_switches();
      await press_keys("@", "a");
      await poll_until(`@a run ${run} to replay 3J`, async () => (await selected_index()) === 4);
      await context.sleep(500);
      expect((await selected_index()) === 4 && (await switch_count()) === 1, `@a run ${run} left tab ${await selected_index()} after ${await switch_count()} switches, not one switch to tab 4`);
    }
  });

  await run_case("a held J on about:preferences records one step", async () => {
    await home("bmm_macro_hold");
    // On a web page DesertFox's content script runs J through the router, which records every repeat, so the held key must stay on module pages: more of them than it repeats.
    const module_tabs = 12;
    await open_tab("about:preferences");
    for (let index = 1; index < module_tabs; index++) await open_tab("about:robots");
    const first = (await selected_index()) - (module_tabs - 1);
    await select_index(first);
    await focus_page();
    await start_recording("a");
    await watch_switches();
    await steps.trace_keys();
    await send_keys("-M", "shift", "-P", "J", "-s", "800", "-p", "J", "-m", "shift");
    await poll_until("the held J to repeat", async () => (await switch_count()) > 1, { timeout_ms: 3000 });
    const switches = await switch_count();
    expect(switches < module_tabs, `the held J switched ${switches} times, past the module pages`);
    await focus_page();
    const kept = await stop_recording();
    if (!(kept.length === 1 && kept[0].id === "tab.next")) {
      // The keydowns the window saw with their repeat mark, and the steps the module sent the extension. The module's own count of the keys it took is private to it.
      const sent = await read_state(async () => ((await session_value("desertfox_browser_module_from_module")) ?? []).filter((message) => message.kind === "macro.step").map(({ args }) => args));
      throw new Error(`the held key recorded ${JSON.stringify(kept)} over ${switches} switches, not one J (keydowns ${JSON.stringify(await steps.key_trace())}, macro.step messages ${JSON.stringify(sent)})`);
    }
  });

  // From here on: vim mode in a text field, on pages the browser module gives DesertFox's page code.
  const FIELDS = {
    textarea: '<textarea id="f"></textarea>',
    email: '<input id="f" type="email">',
    number: '<input id="f" type="number">',
    rich: '<div id="f" contenteditable="true"></div>',
    password: '<input id="f" type="password">',
  };
  const to_blob = (html) => `<!doctype html><title>to blob</title><script>location.href = URL.createObjectURL(new Blob([${JSON.stringify(html).replaceAll("</", "<\\/")}], { type: "text/html" }));</script>`;
  const NOTHING_MS = 800;
  const server = createServer((request, response) => {
    // Keeps a replay waiting: the load answers 204 after a pause, so the page stays.
    if (request.url === "/nothing") return void setTimeout(() => response.writeHead(204).end(), NOTHING_MS);
    if (request.url === "/linked.pdf") return void response.writeHead(200, { "content-type": "application/pdf" }).end(make_linked_pdf(`${origin}/target`), "latin1");
    const field = FIELDS[request.url.slice("/blob_".length)];
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(field ? to_blob(`<!doctype html><title>blob</title><p>text</p>${field}`) : `<!doctype html><title>web</title>${FIELDS.textarea}`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  on_teardown(() => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const vim = (keys) => ({ id: "vim.keys", args: { mode: "vim", keys } });
  const insert = (keys) => ({ id: "vim.keys", args: { mode: "insert", keys } });
  const ESCAPE = { id: "mode.escape", args: {} };
  const PAUSE = { id: "open.url", args: { url: `${origin}/nothing`, where: "here" } };
  const store_macro = (macro) => in_background(`browser.storage.local.set({ desertfox_register_a: ${JSON.stringify(macro)} })`);
  const mode_now = () => chrome(`(async () => { const bar = ${W}.document.getElementById("desertfox-statusbar"); return bar?.hasAttribute("data-on") ? (bar.querySelector(".dfx-left")?.firstElementChild?.textContent ?? null) : null; })()`);
  const wait_mode = (mode) => poll_until(mode, async () => String(await mode_now()).includes(mode), { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}, the bar shows ${await mode_now()} and ${await steps.bar_message()}`); });
  const text_now = () => in_selected_page(`(win) => { const el = win.document.activeElement; return el.value ?? el.innerText.replaceAll("\\u00a0", " ").replace(/\\n+$/, ""); }`);
  const wait_text = (expected, what) => poll_until(`the field to hold ${JSON.stringify(expected)} after ${what}`, async () => (await text_now()) === expected, { timeout_ms: 5000 }).catch(async (error) => { throw new Error(`${error.message}, it holds ${JSON.stringify(await text_now())}, the bar shows ${await mode_now()} and ${await steps.bar_message()}`); });
  const page_code_ran = () => in_selected_page(`(win) => win.document.documentElement?.hasAttribute("data-desertfox-tree-read-ms") ?? false`);
  const recorded = () => in_background(`browser.storage.session.get("desertfox_macro_recording").then((items) => items.desertfox_macro_recording ?? null)`);

  const TOASTS = `[...win.document.documentElement.children].map((child) => child.openOrClosedShadowRoot?.querySelector(".desertfox-toast")).filter(Boolean)`;
  // Call before the stop key, or the wait below passes on an earlier recording's toast.
  const clear_toasts = () => in_selected_page(`(win) => { for (const toast of ${TOASTS}) toast.textContent = ""; return true; }`);
  // The toast comes after the register is written. One that finds its tab closed becomes a notification window, which takes the next case's keys. With the toast wait alone one still opened, hence the 200 ms.
  // Call right after the keys that stop: the toast leaves the page after a few seconds, which other waits can use up.
  const wait_recorded_toast = async () => {
    await poll_until("the toast of the recording", () => in_selected_page(`(win) => ${TOASTS}.some((toast) => toast.textContent.includes("Recorded"))`), { timeout_ms: 10000 });
    await sleep(200);
  };

  const enter_vim = async () => {
    await press_keys(...ALT("n"));
    await wait_mode("VIM [N]");
  };
  const focus_field = (value) => in_selected_page(`(win) => { const el = win.document.getElementById("f"); if ("value" in el) el.value = ${JSON.stringify(value)}; else el.textContent = ${JSON.stringify(value)}; el.focus(); return true; }`);
  async function open_field(kind, value) {
    await open_tab(`${origin}/blob_${kind}`, { loaded: (spec) => spec.startsWith("blob:http:") });
    await poll_until("the page code on the blob: page", page_code_ran, { timeout_ms: 8000 });
    await focus_page();
    await focus_field(value);
    await enter_vim();
    await press_keys("0");
  }
  const record_a = async (keys) => {
    await in_background(`browser.storage.local.remove("desertfox_register_a")`);
    await press_keys("q", "a");
    await poll_until("the recording into a", async () => (await recorded())?.register === "a");
    await wait_mode("VIM [N]");
    await sleep(200);
    await keys();
    await sleep(200);
    await clear_toasts();
    await press_keys("q");
    await wait_recorded_toast();
    await poll_until("q to end the recording", async () => (await recorded()) === null);
    await poll_until("the macro in register a", async () => Array.isArray(await macro_a()));
    return macro_a();
  };

  await setup("turn the page code on", async () => {
    await home("bmm_pages_on");
    await run_line(":set browser_module_pages true");
    await poll_until("the config snapshot with the setting on", async () => (await session_value("desertfox_browser_module_snapshot_config"))?.value?.settings?.browser_module_pages === true);
  });

  for (const [kind, start, once] of [
    ["textarea", "one two three", "xane two three"],
    ["email", "one@two.org", "xane@two.org"],
    ["rich", "one two three", "xane two three"],
  ])
    await run_case(`${kind} on a blob: page: a macro is recorded with its insert keys as pressed, @a and a count replay it, and one u takes a replay back`, async () => {
      await home(`bmm_vim_${kind}`);
      await open_field(kind, start);
      const macro = await record_a(async () => {
        await press_keys("x", "i");
        await wait_mode("VIM [I]");
        await press_keys("a", "b", "-k", "BackSpace", "-k", "Left", "x", "-k", "Escape");
        await wait_mode("VIM [N]");
        await wait_text(once, "the recording");
      });
      const expected = [vim("x i"), insert("a b <Backspace> <ArrowLeft> x"), ESCAPE];
      expect(JSON.stringify(macro.map(({ id, args }) => ({ id, args: args ?? {} }))) === JSON.stringify(expected), `the macro holds ${JSON.stringify(macro)}`);
      await press_keys("0", "@", "a");
      const after_one = `xa${once.slice(1)}`;
      await wait_text(after_one, "@a");
      await wait_mode("VIM [N]");
      await sleep(300);
      await press_keys("u");
      await wait_text(once, "u");
      await press_keys(...CTRL("r"));
      await wait_text(after_one, "<C-r>");
      await press_keys("u");
      await wait_text(once, "the second u");
      await press_keys("0", "2", "@", "a");
      const after_two = `xaa${once.slice(1)}`;
      await wait_text(after_two, "2@a");
      await wait_mode("VIM [N]");
      await sleep(300);
      await press_keys("u");
      await wait_text(once, "u after 2@a");
      await close_selected_tab();
    });

  // The background reaches a locked page through the browser module, where its messages can arrive in another order than on a web page.
  await run_case("a q typed in one burst with the start of a recording stops it on a blob: page", async () => {
    await home("bmm_vim_burst");
    await open_field("textarea", "abcdefgh");
    for (let round = 0; round < 4; round++) {
      await focus_field("abcdefgh");
      await wait_mode("VIM [N]");
      await in_background(`browser.storage.local.remove("desertfox_register_a")`);
      await clear_toasts();
      await press_keys("qa0xq");
      await wait_recorded_toast();
      await poll_until("the macro in register a", async () => Array.isArray(await macro_a()));
      expect(JSON.stringify((await macro_a()).map(({ id, args }) => ({ id, args }))) === JSON.stringify([vim("0 x")]), `the macro holds ${JSON.stringify(await macro_a())}`);
      expect((await recorded()) === null, "the recording is still on");
      await wait_text("bcdefgh", "qa0xq");
    }
    await close_selected_tab();
  });

  await run_case("keys typed on a blob: page while a macro plays wait, type after it and are the user's own undo", async () => {
    await home("bmm_vim_held");
    await open_field("textarea", "abcdefgh");
    await store_macro([vim("x i"), insert("1 <ArrowLeft> 2"), PAUSE, insert("3")]);
    await press_keys("@", "a");
    await wait_text("21bcdefgh", "the part before the pause");
    await press_keys("4", "-k", "BackSpace", "5");
    await sleep(200);
    expect((await text_now()) === "21bcdefgh", `the keys did not wait: ${await text_now()}`);
    await wait_text("2351bcdefgh", "the macro and the held keys");
    await press_keys("-k", "Escape");
    await wait_mode("VIM [N]");
    await press_keys("u");
    await wait_text("231bcdefgh", "u of the typed text");
    await press_keys("u");
    await wait_text("abcdefgh", "u of the macro");
    await close_selected_tab();
  });

  await run_case("Escape on a blob: page stops a macro in vim mode, and one u takes back the part it did", async () => {
    await home("bmm_vim_stop");
    await open_field("textarea", "abcdef");
    await store_macro([vim("x x"), PAUSE, vim("x")]);
    await press_keys("@", "a");
    await wait_text("cdef", "the part before the pause");
    await press_keys("-k", "Escape");
    await sleep(NOTHING_MS + 400);
    await wait_text("cdef", "Escape");
    await press_keys("u");
    await wait_text("abcdef", "u");
    await close_selected_tab();
  });

  await run_case("a password field on a blob: page puts no typed character in a macro", async () => {
    await home("bmm_vim_secret");
    await open_field("password", "abcdef");
    const macro = await record_a(async () => {
      await press_keys("x", "f", "e", "i");
      await wait_mode("VIM [I]");
      await press_keys("Z", "9", "-k", "Escape");
      await wait_mode("VIM [N]");
      await wait_text("bcdZ9ef", "typing");
    });
    // The typed text is left out, and `<Secret>` stands for the `f e`.
    expect(JSON.stringify(macro.map(({ id, args }) => ({ id, args: args ?? {} }))) === JSON.stringify([vim("x <Secret> i"), ESCAPE]), `the macro holds ${JSON.stringify(macro)}`);
    await close_selected_tab();
  });

  await run_case("the PDF viewer's page number box takes a macro with its insert keys and one u", async () => {
    await home("bmm_vim_pdf");
    await open_tab(`${origin}/linked.pdf`);
    await poll_until("the PDF to draw", () => in_selected_page(`(win) => !!win.document.querySelector(".textLayer span")`), { timeout_ms: 10000 });
    await poll_until("the page code on the PDF viewer", page_code_ran, { timeout_ms: 8000 });
    await focus_page();
    await in_selected_page(`(win) => { win.document.getElementById("pageNumber").focus(); return true; }`);
    await enter_vim();
    const before = await text_now();
    await store_macro([vim("0 i"), insert("2 3 <Backspace> 4"), ESCAPE]);
    await press_keys("@", "a");
    await wait_text(`24${before}`, "@a");
    await wait_mode("VIM [N]");
    await sleep(300);
    await press_keys("u");
    await wait_text(before, "u");
    await close_selected_tab();
  });

  await run_case("a macro crosses from a field on a blob: page to one on a web page, with one undo in each", async () => {
    await home("bmm_vim_cross");
    await open_tab(`${origin}/web`);
    await open_field("textarea", "abcdef");
    await store_macro([vim("x x"), ESCAPE, { id: "tab.prev", args: {} }, { id: "page.focus_input", args: {} }, { id: "text.insert", args: { text: "web text" } }, { id: "vim.enter", args: {} }, vim("0 x x")]);
    await press_keys("@", "a");
    await wait_text("b text", "the macro on the web page");
    await sleep(300);
    await press_keys("u");
    await wait_text("web text", "u for the keys after vim mode loaded");
    await select_index((await selected_index()) + 1);
    await in_selected_page(`(win) => { win.document.getElementById("f").focus(); return true; }`);
    await wait_text("cdef", "the macro on the blob: page");
    await enter_vim();
    await press_keys("u");
    await wait_text("abcdef", "u on the blob: page");
  });

  await run_case("a reload of DesertFox in the middle of a macro on a blob: page ends it, and the field takes keys and macros again", async () => {
    await home("bmm_vim_reload");
    await open_field("textarea", "abcdefgh");
    await store_macro([vim("x i"), insert("1 2"), PAUSE, insert("3")]);
    await press_keys("@", "a");
    await wait_text("12bcdefgh", "the part before the pause");
    // The next page code writes it again as it starts.
    await in_selected_page(`(win) => { win.document.documentElement.removeAttribute("data-desertfox-tree-read-ms"); return true; }`);
    await in_background(`browser.storage.local.remove("desertfox_reinject_report").then(() => browser.storage.local.set({ desertfox_reload_pending: Date.now() })).then(() => setTimeout(() => browser.runtime.reload(), 0))`);
    await wait_reinject_report();
    await poll_until("the page code after the reload", page_code_ran, { timeout_ms: 10000 });
    await sleep(NOTHING_MS);
    await wait_text("12bcdefgh", "the reload");
    await focus_page();
    await focus_field("abc");
    await press_keys("z");
    await wait_text("abcz", "a typed key");
    await enter_vim();
    await store_macro([vim("0 x x")]);
    await press_keys("@", "a");
    await wait_text("cz", "@a after the reload");
    await sleep(300);
    await press_keys("u");
    await wait_text("abcz", "u after the reload");
    await close_selected_tab();
  });

  await run_case("a switch from a blob: page to another tab in the middle of a macro stops it there, and the field takes keys again", async () => {
    await home("bmm_vim_switch");
    await open_field("textarea", "abcdefgh");
    const blob_index = await selected_index();
    await store_macro([vim("x i"), insert("1 2"), PAUSE, insert("3")]);
    await press_keys("@", "a");
    await wait_text("12bcdefgh", "the part before the pause");
    await select_index(0);
    await sleep(NOTHING_MS + 400);
    await select_index(blob_index);
    await focus_page();
    await in_selected_page(`(win) => { win.document.getElementById("f").focus(); return true; }`);
    await wait_text("12bcdefgh", "the switch");
    await enter_vim();
    await press_keys("0", "x");
    await wait_text("2bcdefgh", "x");
    await press_keys("u");
    await wait_text("12bcdefgh", "u of x");
    await press_keys("u");
    await wait_text("abcdefgh", "u of the macro");
    await close_selected_tab();
  });
}
