// The browser module's devtools keymap mode, with the private Firefox: the keymap's `devtools` rows run in DevTools.
// gg and G, one case per list that the module has a row for: the Debugger sources and call stack, the Network rows and messages, the Accessibility, Memory and DOM trees and the Console output. A list whose case fails loses its row.
// The walk of G in the markup view, the presses of both keys in the Storage tree, the press and the loads of the Storage table, their caps, and what ends them.
// The 1 s rule of a held g, docked and in a DevTools window of its own, Escape after g, a remap and an unbind, a row on r around the hints' own r, the g panel and the ? list with a remap, and the pushed table of an extension that sends no rows.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { MODULE_PREF, module_steps, NO_EFFECT_MS } from "./browser_module_steps.mjs";

export const areas = ["tabs", "keys"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const DT = `const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs"); const { gDevTools } = require("devtools/client/framework/devtools");`;
const TOOLBOX = `${DT} const tb = gDevTools.getToolboxForTab(${W}.gBrowser.selectedTab);`;
const PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>keymap</title><main><section id='sec'><p>one</p></section><p>two</p></main>")}`;
const LOG_PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>log</title><script>for (let n = 0; n < 200; n++) console.log('line ' + n)</script>")}`;
const STACK_PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>stack</title><script>function deep(n) { if (n) return deep(n - 1); debugger; } addEventListener('message', () => deep(3));</script>")}`;
const CONTROLS_PAGE = `data:text/html,${encodeURIComponent("<!doctype html><title>controls</title><h1>one</h1><button>two</button><button>three</button><p>four</p>")}`;
const lists_page = (lists) => `data:text/html,${encodeURIComponent(`<!doctype html><title>lists</title><main><section>top</section></main><script>for (let n = 0; n < ${lists}; n++) { const list = document.querySelector('main').appendChild(document.createElement('div')); for (let m = 0; m < 110; m++) list.append(document.createElement('p')); }</script>`)}`;
// The caps of one walk and the rows of one Storage load are the module's and DevTools' own.
const MAX_ROW_STEPS = 500;
// Fewer than the rows of the page a walk is stopped on, so a walk that ran to its end is seen.
const STOPPED_STEPS = 250;
const LATE_ROUNDS = 2;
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

  // ---- The walks of gg and G where a list takes no Home or End.

  // The nodes that show in the markup view, and the place of the selected one.
  const MARKUP = `${TOOLBOX} ${PLACE} const markup = tb.getPanel("inspector").markup; const shown = [...markup.doc.querySelectorAll("li.child")].filter((row) => row.offsetParent && row.container?.node); const at = shown.findIndex((row) => row.container === markup._selectedContainer);`;
  const markup_place = () => chrome(`(async () => { ${MARKUP} return place_of(at, shown.length); })()`);
  const markup_at = () => chrome(`(async () => { ${MARKUP} return at; })()`);
  const markup_state = () => chrome(`(async () => { ${MARKUP} return at + " of " + shown.length; })()`);
  // Counted in the markup view, past the module.
  const arrow_count = () => chrome(`(async () => Services.desertfox_key_test_arrows ?? null)()`);
  async function count_arrows() {
    on_teardown(() => chrome(`(async () => { delete Services.desertfox_key_test_arrows; })()`));
    await chrome(`(async () => { ${MARKUP} Services.desertfox_key_test_arrows = 0; markup.win.addEventListener("keydown", (event) => event.key === "ArrowDown" && Services.desertfox_key_test_arrows++, true); })()`);
  }
  // The markup view shows 100 rows of each list. Three make a walk of some seconds, six more rows than one walk covers.
  async function open_long_markup(id, lists = 3) {
    await home(`bm_dtk_${id}`);
    await open_tab(lists_page(lists));
    await show_tool("inspector");
    await chrome(`(async () => { ${TOOLBOX} await tb.getPanel("inspector").markup.expandAll(); })()`);
    await poll_until("the lists to open", () => chrome(`(async () => { ${MARKUP} return shown.length > ${lists * 100}; })()`), { timeout_ms: 15000 });
    await focus_markup();
    await count_arrows();
  }
  // G, with its walk well under way and far from its end.
  async function start_markup_walk() {
    const before = await arrow_count();
    await press_keys("G");
    await poll_until("the walk to be under way", async () => (await arrow_count()) > before + 5, { timeout_ms: 4000 });
  }
  async function walk_to_stop() {
    for (let before = -1; before !== (await arrow_count()); ) {
      before = await arrow_count();
      await sleep(NO_EFFECT_MS);
    }
  }
  async function no_more_arrows(what) {
    const before = await arrow_count();
    await sleep(NO_EFFECT_MS);
    const after = await arrow_count();
    expect(after === before && after < STOPPED_STEPS, `${what}: ${after - before} stray steps of ${after}`);
    expect((await module_status())?.errors?.length === 0, `${what}: errors ${JSON.stringify((await module_status())?.errors)}`);
  }

  await run_case("in the markup view G walks to the last node shown and gg selects the html node", async () => {
    await open_inspector("markup");
    await press_keys("G");
    await wait_for("G selects the last node", markup_place, "last");
    await count_arrows();
    await press_keys("G");
    await poll_until("G on the last node to try one step", async () => (await arrow_count()) === 1, { timeout_ms: 3000 });
    await no_more_arrows("G on the last node");
    expect((await markup_place()) === "last", "G on the last node moved");
    await press_keys(...G);
    await wait_for("gg selects the html node", selected_node, "html");
    await press_keys("G");
    await wait_for("G from the html node", markup_place, "last");
  });

  await run_case("in the markup view a walk stops after its 500 steps, the next G goes on, and no hidden node is shown", async () => {
    await open_long_markup("cap", 6);
    const hidden_notes = () => chrome(`(async () => { ${MARKUP} return markup.doc.querySelectorAll(".more-nodes").length; })()`);
    const notes = await hidden_notes();
    expect(notes > 0, "the page hides no nodes");
    const from = await markup_at();
    await press_keys("G");
    // A busy machine takes over 12 s for the steps, so the wait lasts as long as the walk moves.
    await walk_to_stop();
    expect((await arrow_count()) === MAX_ROW_STEPS, `the walk stopped after ${await arrow_count()} steps, focus ${await where()}`);
    await wait_for("the walk ends 500 rows on", markup_at, from + MAX_ROW_STEPS);
    await press_keys("G");
    await walk_to_stop();
    expect((await markup_place()) === "last", `the next G stopped at ${await markup_state()}, focus ${await where()}`);
    expect((await hidden_notes()) === notes, "the walk showed hidden nodes");
  });

  // What ends a walk. Each takes the toolbox away from the markup view or types a key there.
  const WALK_ENDS = {
    "a j": () => press_keys("j"),
    "a key with no row": () => press_keys("x"),
    "a chord": () => press_keys("-M", "ctrl", "-k", "F9", "-m", "ctrl"),
    "the focus in the page": () => chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`),
    "the focus in the search box": () => chrome(`(async () => { ${TOOLBOX} const panel = tb.getPanel("inspector"); panel.panelWin.focus(); panel.searchBox.focus(); })()`),
    "another tab": () => chrome(`(async () => { const w = ${W}; w.gBrowser.selectedTab = w.gBrowser.tabs[0]; })()`),
  };
  for (const [name, stop] of Object.entries(WALK_ENDS)) {
    await run_case(`${name} ends a walk in the markup view`, async () => {
      await open_long_markup("stop");
      await start_markup_walk();
      await stop();
      await no_more_arrows(name);
    });
  }

  await run_case("Escape ends a walk in the markup view and opens no split console", async () => {
    await open_long_markup("stop_escape");
    await start_markup_walk();
    await press_keys("-k", "Escape");
    await no_more_arrows("Escape");
    expect(!(await split_open()), "Escape opened the split console");
  });

  await run_case("gg and gt end a walk in the markup view and run, and a second G starts over", async () => {
    await open_long_markup("stop_keys");
    await start_markup_walk();
    await press_keys(...G);
    await wait_for("gg selects the html node", selected_node, "html");
    await no_more_arrows("gg");
    await start_markup_walk();
    await press_keys("G");
    const at_second = await arrow_count();
    await poll_until("the second G to walk on", async () => (await arrow_count()) > at_second + 5, { timeout_ms: 3000 });
    const next = await tool_after(1);
    await press_keys("g", "t");
    await wait_for("gt selects the next tool", tool, next);
    const before = await arrow_count();
    await sleep(NO_EFFECT_MS);
    expect((await arrow_count()) === before, "steps after gt");
  });

  await run_case("a closed toolbox ends a walk in the markup view", async () => {
    await open_long_markup("stop_close");
    await start_markup_walk();
    await chrome(`(async () => { ${TOOLBOX} await tb.destroy(); })()`);
    await no_more_arrows("the closed toolbox");
  });

  // The markup document stays. Only its tree goes.
  await run_case("a reload of the page during a walk leaves no walk and no error", async () => {
    await open_long_markup("stop_reload");
    await start_markup_walk();
    await chrome(`(async () => { ${W}.gBrowser.selectedBrowser.reload(); })()`);
    await sleep(1500);
    await no_more_arrows("the reload");
  });

  await run_case("in a DevTools window of its own G walks the markup view", async () => {
    await open_inspector("walk_window");
    await in_devtools_window(async () => {
      await focus_markup();
      await press_keys("G");
      await wait_for("G selects the last node", markup_place, "last");
      await press_keys(...G);
      await wait_for("gg selects the html node", selected_node, "html");
    });
  });

  const STORAGE = `${TOOLBOX} const storage = tb.getPanel("storage"); const doc = storage._panelWin.document;`;
  const STORAGE_TREE = `${STORAGE} ${PLACE} const rows = [...doc.querySelectorAll("#storage-tree .tree-widget-item")].filter((row) => !row.closest(".tree-widget-item:not([expanded]) + ul")); const at = rows.findIndex((row) => row.classList.contains("theme-selected"));`;
  const STORAGE_TABLE = `${STORAGE} ${PLACE} const cells = [...doc.querySelectorAll("#storage-table #name .table-widget-cell")].filter((cell) => cell.clientWidth > 0); const at = cells.findIndex((cell) => cell.classList.contains("theme-selected"));`;
  const tree_place = () => chrome(`(async () => { ${STORAGE_TREE} return place_of(at, rows.length); })()`);
  const table_rows = () => chrome(`(async () => { ${STORAGE_TABLE} return cells.map((cell) => cell.getAttribute("value")).slice(0, 5).join(" "); })()`);
  const table_count = () => chrome(`(async () => { ${STORAGE_TABLE} return cells.length; })()`);
  const table_key = () => chrome(`(async () => { ${STORAGE_TABLE} return cells[at]?.getAttribute("value") ?? "none"; })()`);
  const table_ends = () => chrome(`(async () => { ${STORAGE} const body = doc.querySelector(".table-widget-body"); return (body.scrollTop < 2 ? "top" : "") + (body.scrollTop > body.scrollHeight - body.clientHeight - 2 ? "end" : ""); })()`);
  const key_of = (index) => `k${String(index).padStart(4, "0")}`;

  // Storage on a page of the test server with `count` localStorage keys and a page of a second host in a frame.
  async function open_storage(id, count) {
    await home(`bm_dtk_${id}`);
    const url = context.url_of("page", `bm_dtk_${id}_page`);
    await open_tab(url.replace("127.0.0.1", "localhost"));
    await in_selected_page(`(win) => { win.localStorage.clear(); for (let n = 0; n < ${count}; n++) win.localStorage.setItem("k" + String(n).padStart(4, "0"), "v"); win.sessionStorage.setItem("one", "1"); win.document.body.appendChild(win.document.createElement("iframe")).src = ${JSON.stringify(url)}; return true; }`);
    await show_tool("storage");
    await poll_until("the storage tree to list both hosts", () => chrome(`(async () => { ${STORAGE} return doc.querySelectorAll('#storage-tree li[data-id^=\\'["localStorage","\\']').length === 2; })()`), { timeout_ms: 10000 });
  }
  // The table of one storage type of the page's own host, with the table focused and no row selected.
  async function focus_table(type, want) {
    await chrome(`(async () => { ${STORAGE} const row = [...doc.querySelectorAll("#storage-tree li[data-id]")].find((one) => one.getAttribute("data-id").startsWith('["${type}","http://localhost')); storage.UI.tree.selectedItem = JSON.parse(row.getAttribute("data-id")); })()`);
    await poll_until(`${want} rows in the ${type} table`, async () => (await table_count()) === want, { timeout_ms: 5000 });
    await chrome(`(async () => { ${STORAGE} doc.defaultView.focus(); doc.querySelector(".table-widget-body").focus(); })()`);
    await focus_in_devtools();
  }
  async function no_more_rows(what) {
    const before = await table_count();
    await sleep(NO_EFFECT_MS);
    const after = await table_count();
    expect(after === before, `${what}: the table went on to load, ${before} to ${after}`);
    expect((await module_status())?.errors?.length === 0, `${what}: errors ${JSON.stringify((await module_status())?.errors)}`);
  }

  const tree_item = () => chrome(`(async () => { ${STORAGE} return JSON.stringify(storage.UI.tree.selectedItem); })()`);
  const tree_size = () => chrome(`(async () => { ${STORAGE_TREE} return rows.length; })()`);
  // The tree with the focus and its first row selected. `closed` closes each type first.
  async function focus_tree(closed) {
    await chrome(`(async () => { ${STORAGE} const items = [...doc.querySelectorAll("#storage-tree li[data-id]")]; doc.defaultView.focus(); items[0].focus(); storage.UI.tree.selectedItem = JSON.parse(items[0].getAttribute("data-id")); if (${closed}) for (const item of items) item.querySelector(".tree-widget-item").removeAttribute("expanded"); })()`);
    await focus_in_devtools();
  }
  async function last_tree_row(what) {
    await press_keys("G");
    await wait_for(`${what}: G selects the last row`, tree_place, "last");
    await wait_for(`${what}: the table of the last row`, table_rows, "one");
    // A late answer for another row clears the table or adds its rows.
    await sleep(NO_EFFECT_MS);
    expect((await table_rows()) === "one" && (await tree_place()) === "last", `${what}: ${await tree_place()} with the rows "${await table_rows()}"`);
  }

  await run_case("in the Storage tree G goes to the last row and gg to the first, and the table shows the last row's own items", async () => {
    await open_storage("tree", 120);
    await focus_tree(false);
    for (let round = 0; round < 4; round++) {
      await last_tree_row(`round ${round}`);
      await press_keys(...G);
      await wait_for("gg selects the first row", tree_place, "first");
    }
    await press_keys(...G);
    await no_more_rows("gg on the first row");
    expect((await tree_place()) === "first", "gg on the first row moved");
  });

  await run_case("in a closed Storage tree G opens the last type alone and selects its last row, and a second G changes nothing", async () => {
    await open_storage("tree_closed", 120);
    await focus_tree(true);
    const closed = await tree_size();
    await last_tree_row("closed");
    expect((await tree_size()) === closed + 2, `the tree went from ${closed} rows to ${await tree_size()}`);
    const item = await tree_item();
    await press_keys("G");
    await sleep(NO_EFFECT_MS);
    expect((await tree_item()) === item && (await tree_size()) === closed + 2 && (await table_rows()) === "one", "the second G changed the tree");
  });

  await run_case("in the Storage tree a storage type that answers late leaves the last row's table as it is", async () => {
    await open_storage("tree_late", 120);
    for (const late_ms of [20, 50, 150]) {
      await chrome(`(async () => { ${STORAGE} for (const front of Object.values(storage.UI.storageResources.indexedDB)) { front.desertfox_key_test_fields ??= front.getFields.bind(front); front.getFields = async (...args) => { await new Promise((resolve) => doc.defaultView.setTimeout(resolve, ${late_ms})); return front.desertfox_key_test_fields(...args); }; } })()`);
      for (let round = 0; round < LATE_ROUNDS; round++) {
        await focus_tree(round % 2 === 1);
        await sleep(300);
        await last_tree_row(`${late_ms} ms late, round ${round}`);
      }
    }
  });

  await run_case("a closed toolbox right after G in the Storage tree leaves no error, and G works in the next toolbox", async () => {
    await open_storage("tree_close", 10);
    await focus_tree(true);
    await press_keys("G");
    await chrome(`(async () => { ${TOOLBOX} await tb.destroy(); })()`);
    await sleep(NO_EFFECT_MS);
    expect((await module_status())?.errors?.length === 0, `errors ${JSON.stringify((await module_status())?.errors)}`);
    await chrome(`(async () => { Services.desertfox_key_test_toolbox = null; ${W}.gBrowser.selectedBrowser.focus(); })()`);
    await show_tool("storage");
    await poll_until("the storage tree again", async () => (await tree_size()) > 1, { timeout_ms: 10000 });
    await sleep(NO_EFFECT_MS);
    await focus_tree(false);
    await last_tree_row("the next toolbox");
  });

  await run_case("in the Storage table G loads the rest and selects the last row, and gg selects the first", async () => {
    await open_storage("table", 120);
    await focus_table("localStorage", 50);
    for (let round = 0; round < 2; round++) {
      await press_keys("G");
      await wait_for("G selects the last row", table_key, key_of(119));
      await wait_for("the table shows its end", table_ends, "end");
      await press_keys(...G);
      await wait_for("gg selects the first row", table_key, key_of(0));
      await wait_for("the table shows its top", table_ends, "top");
    }
    await no_more_rows("the table");
    await press_keys("j");
    await wait_for("j goes on from there", table_key, key_of(1));
  });

  await run_case("in a filtered Storage table G and gg select the last and the first match, and no row that the filter excludes comes in", async () => {
    await open_storage("table_filter", 120);
    await focus_table("localStorage", 50);
    await chrome(`(async () => { ${STORAGE} const box = doc.querySelector("#storage-searchbox"); box.value = "k001"; box.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); })()`);
    await poll_until("the matches", async () => (await table_count()) === 10, { timeout_ms: 5000 });
    await chrome(`(async () => { ${STORAGE} doc.querySelector(".table-widget-body").focus(); })()`);
    const loaded = () => chrome(`(async () => { ${STORAGE} return doc.querySelectorAll("#storage-table #name .table-widget-cell").length; })()`);
    await press_keys("G");
    await wait_for("G selects the last match", table_key, key_of(19));
    await press_keys(...G);
    await wait_for("gg selects the first match", table_key, key_of(10));
    await press_keys("G");
    await wait_for("G again", table_key, key_of(19));
    // Past the time the module waits for a load.
    await sleep(2500);
    expect((await table_key()) === key_of(19) && (await table_count()) === 10 && (await loaded()) === 50, `${await table_key()}, ${await table_count()} of ${await loaded()} rows show`);
    expect((await module_status())?.errors?.length === 0, `errors ${JSON.stringify((await module_status())?.errors)}`);
  });

  await run_case("in a Storage table of one row G and gg select it, and in one with none they change nothing", async () => {
    await open_storage("one", 0);
    await focus_table("sessionStorage", 1);
    await press_keys("G");
    await wait_for("G selects the row", table_key, "one");
    await press_keys(...G);
    await no_more_rows("one row");
    expect((await table_key()) === "one", "gg left the row");
    await focus_table("localStorage", 0);
    await press_keys("G", ...G);
    await no_more_rows("no row");
    await focus_in_devtools();
  });

  await run_case("in the Storage table G stops after 20 loads on the last loaded row", async () => {
    await open_storage("table_cap", 1200);
    await focus_table("localStorage", 50);
    await press_keys("G");
    // As long as rows come, since a busy machine loads slowly. The module itself gives up on a load after 2 s.
    const growths = [Date.now()];
    for (let count = 50; (await table_key()) !== key_of(1049) && Date.now() - growths.at(-1) < 3500; await sleep(100)) {
      const now = await table_count();
      if (now > count) growths.push(Date.now());
      count = now;
    }
    const longest = Math.max(0, ...growths.slice(1).map((at, index) => at - growths[index]));
    expect((await table_key()) === key_of(1049), `the loads stopped at ${await table_key()} of ${await table_count()}, ${await table_ends()}, the longest load took ${longest} ms, focus ${await where()}`);
    // The table shows its end then, so DevTools loads the next 50 rows by itself.
    await sleep(3000);
    expect((await table_key()) === key_of(1049) && (await table_count()) <= 1100, `the loads went on to ${await table_key()} of ${await table_count()}`);
  });

  for (const [name, stop] of Object.entries({
    "a k": () => press_keys("k"),
    "Escape": () => press_keys("-k", "Escape"),
    "the focus in the tree": () => chrome(`(async () => { ${STORAGE} doc.querySelector("#storage-tree li[data-id]").focus(); })()`),
    "the focus in the page": () => chrome(`(async () => { ${W}.gBrowser.selectedBrowser.focus(); })()`),
  })) {
    await run_case(`${name} ends the loads of a Storage table`, async () => {
      await open_storage("table_stop", 1200);
      await focus_table("localStorage", 50);
      await press_keys("G");
      await poll_until("a load", async () => (await table_count()) >= 100, { timeout_ms: 5000 });
      await stop();
      // A load asked before the end may still arrive.
      await sleep(NO_EFFECT_MS);
      await no_more_rows(name);
      expect((await table_count()) < 1050, `${name}: the loads ran to their end`);
      expect(!(await split_open()), `${name}: the split console opened`);
    });
  }

  await run_case("a closed toolbox ends the loads of a Storage table, and the module stays on", async () => {
    await open_storage("table_close", 1200);
    await focus_table("localStorage", 50);
    await press_keys("G");
    await poll_until("a load", async () => (await table_count()) >= 100, { timeout_ms: 5000 });
    await chrome(`(async () => { ${TOOLBOX} await tb.destroy(); })()`);
    await sleep(NO_EFFECT_MS);
    expect((await module_status())?.errors?.length === 0, `errors ${JSON.stringify((await module_status())?.errors)}`);
  });

  await run_case("the module switched off ends a walk in the markup view", async () => {
    await open_long_markup("stop_off");
    await start_markup_walk();
    try {
      await chrome(`(async () => { Services.prefs.setBoolPref(${JSON.stringify(MODULE_PREF)}, false); })()`);
      const before = await arrow_count();
      await sleep(NO_EFFECT_MS);
      expect((await arrow_count()) === before, "steps after the pref went off");
    } finally {
      await chrome(`(async () => { Services.prefs.setBoolPref(${JSON.stringify(MODULE_PREF)}, true); })()`);
      await poll_until("the devtools rows again", () => has_row("g g"), { timeout_ms: 8000 });
    }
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
