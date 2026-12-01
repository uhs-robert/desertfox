// The browser module's devtools keymap mode, with the private Firefox: the keymap's `devtools` rows run in DevTools.
// gg and G, one case per list that the module has a row for: the Debugger sources and call stack, the Network rows and messages, the Accessibility, Memory and DOM trees and the Console output. A list whose case fails loses its row.
// gg in the markup view, and what G leaves alone there and both in Storage.
// The 1 s rule of a held g, docked and in a DevTools window of its own, Escape after g, a remap and an unbind, a row on r around the hints' own r, the g panel and the ? list with a remap, and the pushed table of an extension that sends no rows.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["tabs", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const DT = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;
const TOOLBOX = `${DT} const tb = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab);`;
const PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>keymap</title><main><section id='sec'><p>one</p></section><p>two</p></main>")}`;
const LOG_PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>log</title><script>for (let n = 0; n < 200; n++) console.log('line ' + n)</script>")}`;
const STACK_PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>stack</title><script>function deep(n) { if (n) return deep(n - 1); debugger; } addEventListener('message', () => deep(3));</script>")}`;
const CONTROLS_PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>controls</title><h1>one</h1><button>two</button><button>three</button><p>four</p>")}`;
const DOM_PREF = "devtools.dom.enabled";
const MESSAGE_COUNT = 12;
const REQUEST_COUNT = 40;
// Past the 1 s of a held first key, with room for a slow timer.
const PAST_PREFIX_MS = 1400;
const G = ["g", "g"];

export async function run_cases(context) {
  const { setup, expect, poll_until, press_keys, on_teardown, sleep, config_copy, load_config_dir, config_dir } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status, home, open_tab, in_selected_page, without_devtools_rows } = steps;

  const rows = async () => (await session_value(STATE_KEY))?.keymap_modes?.devtools ?? [];
  const has_row = async (keys) => (await rows()).some((row) => row.keys.join(" ") === keys);
  await setup("turn the module on", () => steps.turn_on_module());
  await setup("wait for the devtools rows", () => poll_until("the devtools rows", () => has_row("g g"), { timeout_ms: 8000 }));

  async function show_tool(tool) {
    on_teardown(() => chrome(`(async () => { ${DT} const w = ${W}; for (const tab of w.gBrowser.tabs) await gDevTools.closeToolboxForTab(tab); delete Services.desertfox_key_test_toolbox; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); w.focus(); w.gBrowser.selectedBrowser.focus(); })()`));
    await chrome(`(async () => { Services.prefs.clearUserPref("devtools.toolbox.footer.height"); })()`);
    await chrome(`(async () => { ${DT} Services.desertfox_key_test_toolbox = gDevTools.showToolboxForTab(${W}.gBrowser.selectedTab, { toolId: ${JSON.stringify(tool)} }).then(() => "open", (error) => String(error)); })()`);
    await poll_until(`the ${tool} panel to open`, () => chrome(`(async () => { ${TOOLBOX} return tb?.currentToolId === ${JSON.stringify(tool)} && !!tb.getPanel(${JSON.stringify(tool)}); })()`), { timeout_ms: 15000 });
  }
  // Each case ends with no toolbox open and the page focused, as in the other DevTools pieces.
  const run_case = (name, body) => context.run_case(name, async () => {
    try {
      await body();
    } finally {
      await chrome(`(async () => { ${DT} const w = ${W}; for (const toolbox of gDevTools.getToolboxes()) await toolbox.destroy(); w.gBrowser.selectedTab = w.gBrowser.tabs[0]; for (const tab of [...w.gBrowser.tabs].slice(1)) w.gBrowser.removeTab(tab); w.focus(); w.gBrowser.selectedBrowser.focus(); })()`);
    }
  });
  const where = () => chrome(`(async () => { const el = Services.focus.focusedElement; return String(Services.focus.focusedWindow?.location?.href) + " " + (el ? el.localName + "." + el.className : "no element"); })()`);
  async function wait_for(what, read, want) {
    await poll_until(`${what}: ${JSON.stringify(want)}`, async () => JSON.stringify(await read()) === JSON.stringify(want), { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message} (now ${JSON.stringify(await read())}, focus ${await where()}, module ${JSON.stringify((await module_status())?.errors)})`);
    });
  }
  async function stays(keys, read, what) {
    const before = JSON.stringify(await read());
    await press_keys(...keys);
    await sleep(NO_EFFECT_MS);
    const after = JSON.stringify(await read());
    expect(after === before, `${what}: ${keys.join(" ")} changed ${before} to ${after}`);
  }
  async function focus_in_devtools() {
    expect(/^(about:devtools-toolbox|chrome:\/\/devtools\/)/.test(await where()), `the focus is not in DevTools: ${await where()}`);
  }

  const tool = () => chrome(`(async () => { ${TOOLBOX} return tb.currentToolId; })()`);
  const tool_after = (offset) => chrome(`(async () => { ${TOOLBOX} const ids = tb.component.panelDefinitions.map((one) => one.id); return ids[(ids.indexOf(tb.currentToolId) + ${offset} + ids.length) % ids.length]; })()`);
  const selected_node = () => chrome(`(async () => { ${TOOLBOX} return tb.getPanel("inspector").selection.nodeFront?.displayName ?? null; })()`);
  const split_open = () => chrome(`(async () => { ${TOOLBOX} return tb.splitConsole === true; })()`);
  async function focus_markup() {
    await poll_until("the section to be selected in the markup view", () =>
      chrome(`(async () => {
        ${TOOLBOX}
        const inspector = tb.getPanel("inspector");
        const node = await inspector.walker.querySelector(inspector.walker.rootNode, "section");
        await inspector.selection.setNodeFront(node, { reason: "test" });
        const container = inspector.markup.getContainer(node);
        if (!container) return false;
        inspector.markup.doc.defaultView.focus();
        container.focus();
        return true;
      })()`));
    await focus_in_devtools();
  }
  async function open_inspector(id) {
    await home(`bm_dtk_${id}`);
    await open_tab(PAGE);
    await show_tool("inspector");
    await focus_markup();
  }
  const NETWORK = `${TOOLBOX} const doc = tb.getPanel("netmonitor").panelWin.document;`;
  const selected_request = () => chrome(`(async () => { ${NETWORK} return [...doc.querySelectorAll(".request-list-item")].findIndex((row) => row.classList.contains("selected")); })()`);
  const focus_requests = () => chrome(`(async () => { ${NETWORK} doc.querySelector(".request-list-item").click(); doc.defaultView.focus(); doc.querySelector(".requests-list-row-group").focus(); })()`);
  async function open_network(id) {
    await home(`bm_dtk_${id}`);
    await open_tab(PAGE);
    await show_tool("netmonitor");
    await in_selected_page(`(win) => { for (let n = 0; n < ${REQUEST_COUNT}; n++) win.fetch(${JSON.stringify(context.url_of("missing", `bm_dtk_${id}`))} + "&n=" + n).catch(() => undefined); return true; }`);
    await poll_until("the request rows", () => chrome(`(async () => { ${NETWORK} return doc.querySelectorAll(".request-list-item").length === ${REQUEST_COUNT}; })()`), { timeout_ms: 10000 });
    await focus_requests();
    await wait_for("the first row is selected", selected_request, 0);
    await focus_in_devtools();
  }
  async function first_and_last_request(what) {
    await press_keys("G");
    await wait_for(`${what}: G selects the last row`, selected_request, REQUEST_COUNT - 1);
    await press_keys(...G);
    await wait_for(`${what}: gg selects the first row`, selected_request, 0);
  }
  // The toolbox in a window of its own for `body`, docked again after it.
  async function in_devtools_window(body) {
    const windows_before = (await module_status()).windows;
    await chrome(`(async () => { ${TOOLBOX} Services.desertfox_key_test_host = tb.switchHost("window").then(() => "window", (error) => String(error)); })()`);
    try {
      await poll_until("the DevTools window to get the module", async () => (await module_status()).windows === windows_before + 1, { timeout_ms: 10000 });
      await poll_until("the toolbox to sit in the window", () => chrome(`(async () => { ${TOOLBOX} return tb.hostType === "window"; })()`), { timeout_ms: 10000 });
      await chrome(`(async () => { ${TOOLBOX} tb.win.top.focus(); })()`);
      await body();
    } finally {
      await chrome(`(async () => { ${TOOLBOX} delete Services.desertfox_key_test_host; if (tb?.hostType === "window") await tb.switchHost("bottom"); })()`);
    }
  }

  await run_case("docked Network: G selects the last request row and gg the first", async () => {
    await open_network("network");
    await first_and_last_request("docked");
  });

  await run_case("docked Debugger: G goes to the last node of the sources tree and gg to the first", async () => {
    await home("bm_dtk_debugger");
    // The Debugger lists no data: source under a host, so this page comes from the test server under another site name.
    await open_tab(context.url_of("page", "bm_dtk_sources").replace("127.0.0.1", "localhost"));
    await show_tool("jsdebugger");
    const SOURCES = `${TOOLBOX} const doc = tb.getPanel("jsdebugger").panelWin.document; const nodes = [...doc.querySelectorAll(".sources-list .tree-node")];`;
    await poll_until("the sources tree to list more than one node", () => chrome(`(async () => { ${SOURCES} return nodes.length > 1; })()`), { timeout_ms: 10000 });
    await chrome(`(async () => { ${SOURCES} nodes[0].click(); doc.defaultView.focus(); (nodes[0].closest("[role=tree]") ?? nodes[0]).focus(); })()`);
    const place = () => chrome(`(async () => { ${SOURCES} const at = nodes.findIndex((node) => node.classList.contains("focused")); return at < 0 ? "none" : nodes.length < 2 ? "only" : at === 0 ? "first" : at === nodes.length - 1 ? "last" : "between"; })()`);
    // The click closed the open root, so it is the one row left.
    await wait_for("the closed root has the focus", place, "only");
    await focus_in_devtools();
    await press_keys("l");
    await wait_for("l opens the root again", place, "first");
    await press_keys("G");
    await wait_for("G goes to the last node", place, "last");
    await press_keys(...G);
    await wait_for("gg goes to the first node", place, "first");
  });

  await run_case("Console: G scrolls the output to its end and gg to its top, and both type in the console input", async () => {
    await home("bm_dtk_console");
    await open_tab(LOG_PAGE);
    await show_tool("webconsole");
    const OUTPUT = `${TOOLBOX} const hud = tb.getPanel("webconsole").hud; const output = hud.ui.outputNode.ownerDocument.querySelector(".webconsole-output");`;
    await poll_until("the output to overflow", () => chrome(`(async () => { ${OUTPUT} return output.scrollHeight > output.clientHeight * 2; })()`), { timeout_ms: 10000 });
    const place = () => chrome(`(async () => { ${OUTPUT} return output.scrollTop < 2 ? "top" : output.scrollTop + output.clientHeight > output.scrollHeight - 2 ? "end" : "between"; })()`);
    await chrome(`(async () => { ${OUTPUT} hud.ui.outputNode.ownerDocument.defaultView.focus(); hud.ui.jsterm.focus(); })()`);
    const in_input = () => chrome(`(async () => !!Services.focus.focusedElement?.closest?.(".jsterm-input-container"))()`);
    await wait_for("the focus is in the console input", in_input, true);
    await stays(["G", ...G], place, "in the console input");
    await wait_for("the keys typed", () => chrome(`(async () => { ${OUTPUT} return hud.ui.jsterm._getValue(); })()`), "Ggg");
    await press_keys("-k", "Escape", "-k", "Escape");
    await wait_for("a double Escape leaves the input", in_input, false);
    await press_keys(...G);
    await wait_for("gg scrolls to the top", place, "top");
    await press_keys("G");
    await wait_for("G scrolls to the end", place, "end");
  });

  // The place of the row `at` among `count` rows, in words.
  const PLACE = `const place_of = (at, count) => (at < 0 ? "none" : at === 0 ? "first" : at === count - 1 ? "last" : "between");`;
  async function first_and_last(what, place) {
    await press_keys("G");
    await wait_for(`${what}: G goes to the last row`, place, "last");
    await press_keys(...G);
    await wait_for(`${what}: gg goes to the first row`, place, "first");
  }

  await run_case("docked Debugger: G goes to the last frame of the call stack and gg to the first", async () => {
    await home("bm_dtk_stack");
    await open_tab(STACK_PAGE);
    await show_tool("jsdebugger");
    const STACK = `${TOOLBOX} ${PLACE} const doc = tb.getPanel("jsdebugger").panelWin.document; const frames = [...doc.querySelectorAll(".top-frames-list > .frame")];`;
    // The page pauses in the listener, so nothing waits for its answer.
    await in_selected_page(`(win) => { win.postMessage("go", "*"); return true; }`);
    await poll_until("the call stack to list the frames", () => chrome(`(async () => { ${STACK} return frames.length >= 4; })()`), { timeout_ms: 10000 });
    try {
      // The frames show before the editor draws the paused line and takes the focus, which would take it from a frame.
      await poll_until("the editor to take the focus", () => chrome(`(async () => { ${STACK} return !!doc.activeElement?.closest(".cm-editor"); })()`), { timeout_ms: 10000 });
      await chrome(`(async () => { ${STACK} doc.defaultView.focus(); frames[1].focus(); })()`);
      const place = () => chrome(`(async () => { ${STACK} return place_of(frames.indexOf(doc.activeElement), frames.length); })()`);
      await wait_for("a frame in the middle has the focus", place, "between");
      await focus_in_devtools();
      await first_and_last("the call stack", place);
    } finally {
      // A paused page answers no later step. The closing toolbox lets it run on.
      await chrome(`(async () => { ${TOOLBOX} await tb?.destroy(); })()`);
    }
  });

  await run_case("docked Network: G selects the last message of an event stream and gg the first", async () => {
    const server = createServer((request, response) => {
      if (request.url !== "/events") return response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>events</title>");
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (let n = 0; n < MESSAGE_COUNT; n++) response.write(`data: message ${n}\n\n`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    on_teardown(() => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
    await home("bm_dtk_messages");
    await open_tab(`http://127.0.0.1:${server.address().port}/`);
    await show_tool("netmonitor");
    await in_selected_page(`(win) => { win.eval("window.events = new EventSource('/events')"); return true; }`);
    const MESSAGES = `${NETWORK} ${PLACE} const rows = [...doc.querySelectorAll(".message-list-body .message-list-item")];`;
    await poll_until("the event stream's request", () => chrome(`(async () => { ${NETWORK} return doc.querySelectorAll(".request-list-item").length > 0; })()`), { timeout_ms: 10000 });
    await chrome(`(async () => { ${NETWORK} [...doc.querySelectorAll(".request-list-item")].find((row) => row.textContent.includes("events")).click(); })()`);
    await poll_until("the request's details", () => chrome(`(async () => { ${NETWORK} const tab = doc.querySelector("#response-tab"); tab?.click(); return !!tab; })()`), { timeout_ms: 5000 });
    await poll_until("the message list", () => chrome(`(async () => { ${MESSAGES} return rows.length === ${MESSAGE_COUNT}; })()`), { timeout_ms: 10000 });
    await chrome(`(async () => { ${MESSAGES} rows[1].click(); doc.defaultView.focus(); rows[1].focus(); })()`);
    const place = () => chrome(`(async () => { ${MESSAGES} return place_of(rows.findIndex((row) => row.classList.contains("selected")), rows.length); })()`);
    await wait_for("a message in the middle is selected", place, "between");
    await focus_in_devtools();
    await first_and_last("the messages", place);
  });

  // A DevTools tree table: its visible rows, with a row in the middle selected and the table focused.
  async function tree_table_case(tool_id, what) {
    const TABLE = `${TOOLBOX} ${PLACE} const doc = tb.getPanel(${JSON.stringify(tool_id)}).panelWin.document; const table = doc.querySelector(".treeTable"); const rows = [...(table?.querySelectorAll("tbody .treeRow") ?? [])].filter((row) => row.offsetParent);`;
    const row_count = () => chrome(`(async () => { ${TABLE} return rows.length; })()`);
    const select_row = (index) => chrome(`(async () => { ${TABLE} rows[${index}].click(); doc.defaultView.focus(); table.focus(); })()`);
    await poll_until(`${what}: a row`, async () => (await row_count()) > 0, { timeout_ms: 15000 });
    // The Accessibility tree may start with its root row closed.
    if ((await row_count()) < 3) {
      await select_row(0);
      await press_keys("l");
    }
    await poll_until(`${what}: three rows`, async () => (await row_count()) >= 3, { timeout_ms: 10000 });
    await select_row(1);
    const place = () => chrome(`(async () => { ${TABLE} return place_of(rows.findIndex((row) => row.classList.contains("selected")), rows.length); })()`);
    await wait_for(`${what}: a row in the middle is selected`, place, "between");
    await focus_in_devtools();
    await first_and_last(what, place);
  }

  await run_case("docked Accessibility: G selects the last row of the tree and gg the first", async () => {
    await home("bm_dtk_accessibility");
    await open_tab(CONTROLS_PAGE);
    await show_tool("accessibility");
    await tree_table_case("accessibility", "the accessibility tree");
  });

  await run_case("docked DOM: G selects the last row of the tree and gg the first", async () => {
    on_teardown(() => chrome(`(async () => { Services.prefs.clearUserPref(${JSON.stringify(DOM_PREF)}); })()`));
    await chrome(`(async () => { Services.prefs.setBoolPref(${JSON.stringify(DOM_PREF)}, true); })()`);
    await home("bm_dtk_dom");
    await open_tab(PAGE);
    await show_tool("dom");
    await tree_table_case("dom", "the DOM tree");
  });

  await run_case("docked Memory: G goes to the last row of a snapshot's tree and gg to the first", async () => {
    await home("bm_dtk_memory");
    await open_tab(PAGE);
    await show_tool("memory");
    // The tree draws only the rows near the view, so an end counts only with the tree scrolled there.
    const TREE = `${TOOLBOX} ${PLACE} const doc = tb.getPanel("memory").panelWin.document; const tree = doc.querySelector("#heap-view .tree"); const rows = [...(tree?.querySelectorAll(".heap-tree-item") ?? [])];`;
    await chrome(`(async () => { ${TREE} doc.querySelector("#take-snapshot").click(); })()`);
    // The panel opens on its tree map.
    await poll_until("the list of the snapshot's objects", () =>
      chrome(`(async () => { ${TREE} if (rows.length > 2) return true; const view = doc.querySelector("#select-view"); if (view && view.value !== "view-state-census") { view.value = "view-state-census"; view.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true })); } return false; })()`),
    { timeout_ms: 30000 });
    await chrome(`(async () => { ${TREE} doc.defaultView.focus(); tree.focus(); })()`);
    const place = () => chrome(`(async () => { ${TREE} const at = place_of(rows.findIndex((row) => row.classList.contains("focused")), rows.length); return (at === "last" && tree.scrollTop + tree.clientHeight < tree.scrollHeight - 2) || (at === "first" && tree.scrollTop > 2) ? "between" : at; })()`);
    await wait_for("the first row has the focus", place, "first");
    await focus_in_devtools();
    await first_and_last("the snapshot's tree", place);
  });

  await run_case("in the markup view gg selects the html node and G nothing, and in Storage both change nothing", async () => {
    await open_inspector("markup");
    await stays(["G"], selected_node, "G in the markup view");
    await press_keys(...G);
    await wait_for("gg selects the html node", selected_node, "html");
    await stays(["G"], selected_node, "G in the markup view after gg");
    await show_tool("storage");
    const STORAGE = `${TOOLBOX} const storage = tb.getPanel("storage"); const doc = storage._panelWin.document;`;
    await poll_until("the storage tree to list its types", () => chrome(`(async () => { ${STORAGE} return doc.querySelectorAll("#storage-tree .tree-widget-item").length > 1; })()`), { timeout_ms: 10000 });
    const selected = () => chrome(`(async () => { ${STORAGE} return JSON.stringify(storage.UI.tree.selectedItem ?? null); })()`);
    await chrome(`(async () => { ${STORAGE} doc.defaultView.focus(); doc.querySelector("#storage-tree .tree-widget-item").click(); })()`);
    await focus_in_devtools();
    await stays(["G", ...G], selected, "the storage tree");
  });

  await run_case("a held g ends after 1 s, so a late t switches no tool, and a t before that does", async () => {
    await open_inspector("time");
    await press_keys("g");
    await sleep(PAST_PREFIX_MS);
    await stays(["t"], tool, "g, a pause, t");
    await focus_markup();
    const next = await tool_after(1);
    await press_keys("g");
    await sleep(500);
    await press_keys("t");
    await wait_for("g, half a second, t selects the next tool", tool, next);
  });

  await run_case("Escape after g opens no split console and switches no tool, and the next Escape is DevTools'", async () => {
    await open_inspector("escape");
    await press_keys("g", "-k", "Escape");
    await stays(["t"], tool, "g Escape t");
    expect(!(await split_open()), "Escape after g opened the split console");
    await focus_markup();
    await press_keys("-k", "Escape");
    await wait_for("a lone Escape opens the split console", split_open, true);
    await chrome(`(async () => { ${TOOLBOX} await tb.closeSplitConsole(); })()`);
  });

  await run_case("a g held in a toolbox whose tab is left runs no t in the next toolbox", async () => {
    await open_inspector("left");
    await open_tab(`${PAGE}%3C!--second--%3E`);
    await show_tool("inspector");
    await focus_markup();
    await press_keys("g");
    await chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs.at(-2); })()`);
    await focus_markup();
    await stays(["t"], tool, "t in the toolbox of another tab");
  });

  await run_case("a DevTools window of its own: gg, G, gt and the 1 s rule", async () => {
    await open_network("window");
    await in_devtools_window(async () => {
      await focus_requests();
      await wait_for("the first row is selected in the window", selected_request, 0);
      await first_and_last_request("in a DevTools window");
      await press_keys("g");
      await sleep(PAST_PREFIX_MS);
      await stays(["t"], tool, "in a DevTools window: g, a pause, t");
      await focus_requests();
      const next = await tool_after(1);
      await press_keys("g", "t");
      await wait_for("in a DevTools window gt selects the next tool", tool, next);
    });
  });

  await run_case("with s bound to down and j and G unbound in the devtools mode, s moves and j and G do not", async () => {
    await home("bm_dtk_remap");
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-devtools.toml"), '[devtools]\nj = ""\nG = ""\ns = "devtools.move --direction=down"\nzz = "devtools.move --direction=last"\n');
    try {
      await load_config_dir(dir);
      await poll_until("the devtools rows to hold s and zz and neither j nor G", async () => (await has_row("s")) && (await has_row("z z")) && !(await has_row("j")) && !(await has_row("G")), { timeout_ms: 8000 });
      await open_network("remap");
      await press_keys("s");
      await wait_for("s selects the next row", selected_request, 1);
      await stays(["j", "G"], selected_request, "unbound keys");
      await press_keys("z", "z");
      await wait_for("zz selects the last row", selected_request, REQUEST_COUNT - 1);
    } finally {
      // The restore types ,r, so the toolbox goes first and the page takes the focus.
      await chrome(`(async () => { ${DT} for (const toolbox of gDevTools.getToolboxes()) await toolbox.destroy(); })()`);
      await home("bm_dtk_remap_end");
      await load_config_dir(config_dir);
      await poll_until("the devtools rows to hold j again", () => has_row("j"), { timeout_ms: 8000 });
    }
  });

  await run_case("with r bound to down in the devtools mode, r reads the hints again while they show and moves before and after", async () => {
    await home("bm_dtk_r");
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-devtools.toml"), '[devtools]\nr = "devtools.move --direction=down"\n');
    const hints = () => session_value("desertfox_chrome_hints");
    try {
      await load_config_dir(dir);
      await poll_until("the devtools rows to hold r", () => has_row("r"), { timeout_ms: 8000 });
      await open_network("r");
      await press_keys("r");
      await wait_for("r selects the next row", selected_request, 1);
      await press_keys("f");
      await poll_until("the labels", async () => (await hints())?.labels !== undefined, { timeout_ms: 5000 });
      await sleep(NO_EFFECT_MS);
      await press_keys("r");
      await poll_until("r to read again", async () => (await hints())?.read === 1, { timeout_ms: 4000 });
      expect((await selected_request()) === 1, "the r of the hints moved the selection");
      await press_keys("-k", "Escape");
      await poll_until("the hints to end", async () => (await hints()) === null, { timeout_ms: 3000 });
      await press_keys("r");
      await wait_for("r selects the next row after the hints", selected_request, 2);
    } finally {
      await chrome(`(async () => { ${DT} for (const toolbox of gDevTools.getToolboxes()) await toolbox.destroy(); })()`);
      await home("bm_dtk_r_end");
      await load_config_dir(config_dir);
      await poll_until("the devtools rows without r", async () => (await has_row("j")) && !(await has_row("r")), { timeout_ms: 8000 });
    }
  });

  // The module's which-key panel in the newest window, read through its closed shadow root, or null while none is up.
  const WHICHKEY_NOW = `(async () => {
    const host = [...${W}.document.documentElement.children].find((child) => child.className === "desertfox-whichkey-host");
    const root = host?.openOrClosedShadowRoot;
    if (!root) return null;
    return { title: root.querySelector(".chip")?.textContent ?? "", keys: [...root.querySelectorAll(".row .key")].map((key) => key.textContent) };
  })()`;
  const listed_keys = async () => (await chrome(WHICHKEY_NOW))?.keys ?? [];

  await run_case("a remap shows in the g panel and in the ? list, beside the keys it left", async () => {
    await home("bm_dtk_list");
    const dir = config_copy();
    writeFileSync(join(dir, "keymap.d", "90-devtools.toml"), '[devtools]\ngx = "devtools.move --direction=last"\ns = "devtools.move --direction=down"\n');
    try {
      await load_config_dir(dir);
      await poll_until("the devtools rows to hold g x and s", async () => (await has_row("g x")) && (await has_row("s")), { timeout_ms: 8000 });
      await open_network("list");
      await press_keys("g");
      await poll_until("the g panel to list the remap and the default second keys", async () => (await listed_keys()).join(" ") === "g t T x", { timeout_ms: 4000 }).catch(async (error) => {
        throw new Error(`${error.message} (now ${JSON.stringify(await listed_keys())})`);
      });
      await press_keys("-k", "Escape");
      await poll_until("the g panel to close", async () => (await chrome(WHICHKEY_NOW)) === null, { timeout_ms: 3000 });
      await press_keys("?");
      await poll_until("the ? list to show s and j", async () => {
        const keys = await listed_keys();
        return keys.includes("s") && keys.includes("j") && keys.includes("g");
      }, { timeout_ms: 4000 }).catch(async (error) => {
        throw new Error(`${error.message} (now ${JSON.stringify(await listed_keys())}, focus ${await where()}, module ${JSON.stringify((await module_status())?.errors)})`);
      });
      await press_keys("j");
      await poll_until("the ? list to close on the next key", async () => (await chrome(WHICHKEY_NOW)) === null, { timeout_ms: 3000 });
    } finally {
      await chrome(`(async () => { ${DT} for (const toolbox of gDevTools.getToolboxes()) await toolbox.destroy(); })()`);
      await home("bm_dtk_list_end");
      await load_config_dir(config_dir);
      await poll_until("the devtools rows to hold j again", () => has_row("j"), { timeout_ms: 8000 });
    }
  });

  await run_case("with no rows, as from an older extension, the pushed table runs with gg and G beside it", async () => {
    await open_network("fallback");
    await without_devtools_rows(async () => {
      await press_keys("j");
      await wait_for("j selects the next row", selected_request, 1);
      await first_and_last_request("with no rows");
      const next = await tool_after(1);
      await press_keys("g", "t");
      await wait_for("gt selects the next tool", tool, next);
    });
  });
}
