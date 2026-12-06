// The browser module's Inspector search key and the console's Vim keymap, with the private Firefox.
// Search: `/` focuses the Search HTML box, `n` and `N` press DevTools' own match buttons, and Escape in the box keeps its text and selects the node of before `/` again, hiding the suggestion popup first.
// Console: Escape never reaches CodeMirror's Vim keymap in the console input, one Escape stays the console's with the plain keymap, and two close together move the focus to the console output.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["tabs", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const DT = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;
const TOOLBOX = `${DT} const tb = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab);`;
const INSPECTOR = `${TOOLBOX} const inspector = tb.getPanel("inspector"); const box = inspector.panelDoc.getElementById("inspector-searchbox");`;
const PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>search</title><main><section id='sec'><p>one</p></section><p class='hit' id='h1'>a</p><p class='hit' id='h2'>b</p></main>")}`;
const CLICK = `const click = (element) => { const r = element.getBoundingClientRect(); const view = element.ownerDocument.defaultView; for (const [type, buttons] of [["mousedown", 1], ["mouseup", 0]]) view.synthesizeMouseEvent(type, r.left + Math.min(r.width / 2, 40), r.top + r.height / 2, { button: 0, buttons, clickCount: 1, modifiers: 0 }, { isDOMEventSynthesized: false, isWidgetEventSynthesized: false }); };`;
const VIM_PREF = "devtools.editor.keymap";

export async function run_cases(context) {
  const { setup, expect, poll_until, press_keys, on_teardown, sleep } = context;
  const steps = module_steps(context);
  const { chrome, module_status, home, open_tab } = steps;

  await setup("turn the module on", () => steps.turn_on_module());

  async function show_tool(tool) {
    on_teardown(() => chrome(`(async () => { ${DT} const w = ${W}; for (const tab of w.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); delete Services.desertfox_key_test_toolbox; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); w.focus(); w.gBrowser.selectedBrowser.focus(); })()`));
    await chrome(`(async () => { ${DT} Services.desertfox_key_test_toolbox = gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: ${JSON.stringify(tool)} }).then(() => "open", (error) => String(error)); })()`);
    await poll_until(`the ${tool} panel to open`, () => chrome(`(async () => { ${TOOLBOX} return tb?.currentToolId === ${JSON.stringify(tool)} && !!tb.getPanel(${JSON.stringify(tool)}); })()`), { timeout_ms: 15000 });
  }
  // Each case ends with no toolbox open and the page focused. Left to the piece teardown, the toolboxes of the cases before pile up: in one Firefox after the DevTools pieces, a later toolbox then stays on no tool and the inspector panel never opens.
  const run_case = (name, body) => context.run_case(name, async () => {
    try {
      await body();
    } finally {
      await chrome(`(async () => { ${DT} const w = ${W}; for (const toolbox of gDevTools.getToolboxes()) await toolbox.destroy(); w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
    }
  });
  const focused = () =>
    chrome(`(async () => { const el = Services.focus.focusedElement; const url = String(Services.focus.focusedWindow?.document?.documentURI ?? ""); return { url: url.replace(/^.*\\//, ""), id: el?.id ?? "", in_console_input: !!el?.closest?.(".jsterm-input-container") }; })()`);
  const where = async () => JSON.stringify(await focused());
  const errors = async () => (await module_status())?.errors ?? [];
  const expect_no_errors = async (what) => {
    const found = await errors();
    expect(found.length === 0, `${what}: the module logged ${JSON.stringify(found)}`);
  };

  // ---- Inspector search.
  const selected = () => chrome(`(async () => { ${INSPECTOR} return inspector.selection.nodeFront?.getAttribute("id") ?? inspector.selection.nodeFront?.displayName ?? null; })()`);
  const box_value = () => chrome(`(async () => { ${INSPECTOR} return box.value; })()`);
  const split_open = () => chrome(`(async () => { ${TOOLBOX} return tb.splitConsole; })()`);
  async function select_in_markup(id) {
    await poll_until(`#${id} to have a markup container`, () =>
      chrome(`(async () => {
        ${INSPECTOR}
        const node = await inspector.walker.querySelector(inspector.walker.rootNode, "#${id}");
        if (!node) return false;
        await inspector.selection.setNodeFront(node, { reason: "test" });
        const container = inspector.markup.getContainer(node);
        if (!container) return false;
        inspector.markup.doc.defaultView.focus();
        container.focus();
        return true;
      })()`),
    );
    await poll_until(`#${id} selected with the focus in the markup view`, async () => (await selected()) === id && (await focused()).url === "markup.html");
  }
  async function open_inspector(id) {
    await home(`bm_dts_${id}`);
    await open_tab(PAGE);
    await show_tool("inspector");
    await select_in_markup("sec");
  }
  async function wait_for(what, read, want) {
    await poll_until(`${what}: ${JSON.stringify(want)}`, async () => JSON.stringify(await read()) === JSON.stringify(want), { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message} (now ${JSON.stringify(await read())}, focus ${await where()}, module ${JSON.stringify(await errors())})`);
    });
  }
  const in_box = async () => (await focused()).id === "inspector-searchbox";
  const in_markup = async () => (await focused()).url === "markup.html";
  // The query goes in from chrome: typed, it opens the suggestion popup, which one case covers on its own.
  async function search_for(query) {
    await chrome(`(async () => { ${INSPECTOR} box.value = ${JSON.stringify(query)}; })()`);
    await press_keys("-k", "Return");
    await wait_for("Enter finds the first match", selected, "h1");
    expect(await in_box(), `Enter moved the focus out of the box: ${await where()}`);
  }

  await run_case("Inspector: / focuses the search box, Escape keeps the text and selects the node of before, and n and N step the matches from the markup view", async () => {
    await open_inspector("search");
    await press_keys("/");
    await wait_for("/ focuses the box", in_box, true);
    await search_for("p.hit");
    await press_keys("-k", "Escape");
    await wait_for("Escape selects the node of before /", selected, "sec");
    await wait_for("Escape focuses the markup view", in_markup, true);
    expect((await box_value()) === "p.hit", `Escape changed the box's text to ${JSON.stringify(await box_value())}`);
    expect(!(await split_open()), "Escape in the box opened the split console");
    // DevTools keeps its own place in the matches, at the match Enter found, so n goes on from there.
    await press_keys("n");
    await wait_for("n selects the next match", selected, "h2");
    await press_keys("N");
    await wait_for("N selects the match before", selected, "h1");
    expect(await in_markup(), `n or N moved the focus out of the markup view: ${await where()}`);
    await expect_no_errors("search");
  });

  await run_case("Inspector: Escape with the suggestion popup open only hides it, and the next Escape leaves the box", async () => {
    await open_inspector("popup");
    await press_keys("/");
    await wait_for("/ focuses the box", in_box, true);
    const popup_open = () => chrome(`(async () => { ${TOOLBOX} return !!tb.doc.querySelector(".tooltip-visible .devtools-autocomplete-popup"); })()`);
    await press_keys("s");
    await wait_for("typing s opens the suggestion popup", popup_open, true);
    await press_keys("-k", "Escape");
    await wait_for("Escape hides the popup", popup_open, false);
    expect(await in_box(), `the Escape that hid the popup moved the focus: ${await where()}`);
    expect((await box_value()) === "s", `the Escape that hid the popup changed the text to ${JSON.stringify(await box_value())}`);
    await press_keys("-k", "Escape");
    await wait_for("Escape selects the node of before /", selected, "sec");
    await wait_for("Escape focuses the markup view", in_markup, true);
  });

  // ---- The console's double Escape.
  const hint_layers = () => chrome(`(async () => { ${TOOLBOX} if (!tb) return 0; let count = 0; const walk = (doc) => { count += doc.querySelectorAll(".desertfox-devtools-hints").length; for (const frame of doc.querySelectorAll("iframe")) if (frame.contentDocument) walk(frame.contentDocument); }; walk(tb.doc); return count; })()`);
  const console_text = () => chrome(`(async () => { ${TOOLBOX} return tb.getPanel("webconsole").hud.ui.jsterm._getValue(); })()`);
  async function open_console(id, { vim = false } = {}) {
    // Each case sets the keymap: the console reads it when it opens, and the piece's teardown clears it only at the end.
    on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref(${JSON.stringify(VIM_PREF)}); })()`));
    await chrome(`(async () => { ${vim ? `Services.prefs.setStringPref(${JSON.stringify(VIM_PREF)}, "vim")` : `Services.prefs.clearUserPref(${JSON.stringify(VIM_PREF)})`}; })()`);
    await home(`bm_dtc_${id}`);
    await open_tab(PAGE);
    await show_tool("webconsole");
    await chrome(`(async () => { ${TOOLBOX} const hud = tb.getPanel("webconsole").hud; hud.ui.outputNode.ownerDocument.defaultView.focus(); hud.ui.jsterm.focus(); })()`);
    await wait_for("the focus in the console input", async () => (await focused()).in_console_input, true);
  }

  await run_case("console with the Vim keymap: Escape never reaches Vim in the input, Ctrl+C still leaves insert mode, and a double Escape moves the focus out", async () => {
    await open_console("vim", { vim: true });
    await press_keys("i", "a", "b", "-k", "Escape", "x");
    // With Escape at Vim, x in normal mode would delete the b.
    await wait_for("the input after i a b Escape x", console_text, "abx");
    await press_keys("-M", "ctrl", "c", "-m", "ctrl", "x");
    await wait_for("x after Ctrl+C deletes in normal mode", console_text, "ab");
    expect((await focused()).in_console_input, `a single Escape or Ctrl+C moved the focus: ${await where()}`);
    await press_keys("-k", "Escape", "-k", "Escape");
    await wait_for("a double Escape leaves the input", async () => (await focused()).in_console_input, false);
    expect((await focused()).url === "index.html", `the focus left the console: ${await where()}`);
    expect((await console_text()) === "ab", `the double Escape changed the input to ${JSON.stringify(await console_text())}`);
    await expect_no_errors("the console with Vim");
  });

  await run_case("Inspector: after the page reloads, Escape in the box focuses the markup view and logs nothing", async () => {
    await open_inspector("reload");
    await press_keys("/");
    await wait_for("/ focuses the box", in_box, true);
    await search_for("p.hit");
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.reload(); })()`);
    // The walker of the page before the reload refuses its calls while the new one comes up.
    await poll_until("the markup view of the reloaded page", () => chrome(`(async () => { ${INSPECTOR} try { const node = await inspector.walker.querySelector(inspector.walker.rootNode, "#sec"); return !!node && !!inspector.markup.getContainer(node); } catch { return false; } })()`), { timeout_ms: 10000 });
    if (!(await in_box())) await chrome(`(async () => { ${INSPECTOR} ${CLICK} click(box); })()`);
    await wait_for("the focus in the box", in_box, true);
    await press_keys("-k", "Escape");
    await wait_for("Escape focuses the markup view", in_markup, true);
    await expect_no_errors("the page reloaded");
  });

  await run_case("console: one Escape keeps the focus in the input, two close together move it to the console output, two far apart do not", async () => {
    await open_console("plain");
    await press_keys("a", "1", "b");
    await wait_for("a1b types in the input", console_text, "a1b");
    const typed = "a1b";
    await press_keys("-k", "Escape");
    await sleep(500);
    expect((await focused()).in_console_input, `one Escape moved the focus: ${await where()}`);
    expect((await console_text()) === typed, `one Escape changed the input to ${JSON.stringify(await console_text())}`);
    await press_keys("-k", "Escape");
    await sleep(500);
    expect((await focused()).in_console_input, `two Escapes 500 ms apart moved the focus: ${await where()}`);
    expect((await console_text()) === typed, `two Escapes 500 ms apart changed the input to ${JSON.stringify(await console_text())}`);
    await press_keys("-k", "Escape", "-k", "Escape");
    await wait_for("a double Escape leaves the input", async () => (await focused()).in_console_input, false);
    expect((await focused()).url === "index.html", `the focus left the console: ${await where()}`);
    expect((await console_text()) === typed, `the double Escape changed the input to ${JSON.stringify(await console_text())}`);
    // The DevTools keys work again: f shows hint labels over the console.
    await press_keys("f");
    await poll_until("f to show hint labels", async () => (await hint_layers()) > 0, { timeout_ms: 5000 });
    await press_keys("-k", "Escape");
    await poll_until("Escape to end the hints", async () => (await hint_layers()) === 0, { timeout_ms: 5000 });
  });
}
