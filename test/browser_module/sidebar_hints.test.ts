// The chrome hints feature (browser_module/desertfox-chrome-hints.js) over the rows of the revamped sidebar panels and from the vertical tab strip.
// The sidebar's own hand-off of the binding is tested in sidebar.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Node } from "./chrome_dom.ts";
import { box, chrome_document, chrome_window, plain, settle, started, STATE } from "./chrome_windows.ts";
import type { Firefox } from "./chrome_windows.ts";
import { COMMANDS_FILE } from "./fake_firefox.ts";

const HISTORY_URL = "chrome://browser/content/sidebar/sidebar-history.html";
const SYNCED_URL = "chrome://browser/content/sidebar/sidebar-syncedtabs.html";
const ROW_COUNT = 3;
const SIDEBAR_FILE = "desertfox-sidebar.js";
const SIDEBAR_KEYS = [
  { keys: ["j"], id: "sidebar.down" },
  { keys: ["g", "g"], id: "sidebar.first" },
  { keys: ["<Escape>"], id: "sidebar.leave" },
];
const SIDEBAR_STATE = { ...STATE, sidebar_keys: SIDEBAR_KEYS };
type Make = Parameters<typeof started>[0];
// The ;c binding in the sidebar's places is the sidebar feature's, so those tests load it beside chrome hints.
// Keys typed where the focus is, as the sidebar's own listener reads the target.
const typed_at_focus = (run: ReturnType<typeof started>, keys: string[]) => {
  const target = (run.chrome.win as unknown as { document: { commandDispatcher: { focusedElement: unknown } } }).document.commandDispatcher.focusedElement;
  return keys.map((key) => run.chrome.press(key, { target, originalTarget: target }));
};
const type_binding = (run: ReturnType<typeof started>) => typed_at_focus(run, [";", "c"]);
const with_sidebar = (make: Make, state: Record<string, unknown> = SIDEBAR_STATE) => started(make, { files: [SIDEBAR_FILE], state });

// A row of the revamped panels: the main link and a delete button in the row's closed shadow root, the link filling the row as in Firefox.
function tab_row(top: number, href = `https://row${top}.test/`) {
  const row = new Node("sidebar-tab-row", { box: box(0, top, 290, 32) });
  const shadow = new Node("#shadow");
  const main = Object.assign(new Node("a", { id: "fxview-tab-row-main", box: box(0, top, 250, 32) }), { href });
  const remove = new Node("moz-button", { id: "fxview-tab-row-secondary-button", box: box(250, top, 40, 32) });
  shadow.append(main, remove);
  row.openOrClosedShadowRoot = shadow;
  shadow.host = row;
  return { row, main, remove };
}

// A browser window whose sidebar shows `url` at (0, 100), 300 wide, with a group header and ROW_COUNT rows and one row far below the view.
function sidebar_window(firefox: Firefox, { url = HISTORY_URL, system = true, panel_focus = true } = {}) {
  const window = chrome_window(firefox, "navigator:browser", () => undefined);
  const frame = Object.assign(new Node("browser", { box: box(0, 100, 300, 700) }), { clientLeft: 0, clientTop: 0 });
  window.root.append(frame);
  const view = Object.assign(new Node("#panelwindow"), { innerWidth: 300, innerHeight: 700, browsingContext: { embedderElement: frame, fullZoom: 1 } });
  const panel_root = new Node("html");
  const header = new Node("summary", { box: box(0, 0, 290, 24) });
  const rows = Array.from({ length: ROW_COUNT }, (_, index) => tab_row(30 + index * 40));
  const far = tab_row(5000);
  const search = new Node("input", { id: "search-box", box: box(0, 600, 290, 24) });
  panel_root.append(header, ...[...rows, far].map(({ row }) => row), search);
  const panel = chrome_document(panel_root, view, url);
  Object.assign(panel.document, { nodePrincipal: { isSystemPrincipal: system } });
  panel.own();
  window.own();
  const sidebar_browser = { isRemoteBrowser: false, contentDocument: panel.document };
  Object.assign(window.win, { SidebarController: { browser: sidebar_browser } });
  if (panel_focus) window.focus(rows[0]!.row);
  return { ...window, panel, header, rows, far, search, sidebar_browser };
}

const history = (firefox: Firefox) => sidebar_window(firefox);

test(";c with the focus in the history list labels the visible rows and the group header, and not the delete buttons or a row below the view", async () => {
  const run = with_sidebar(history);
  const [g, b] = type_binding(run);
  assert.ok(g!.prevented && b!.prevented);
  const reply = await run.collect_here(5);
  assert.equal(reply?.ok, true, JSON.stringify(reply));
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const rows = run.target_rows();
  assert.equal(rows.length, 1 + ROW_COUNT, "a delete button, a hidden row or the header got no label, or one is missing");
  assert.deepEqual(rows.map((row) => row.slice(1, 3)), [[0, 100], [0, 130], [0, 170], [0, 210]], "the boxes are not in the window's pixels");
  assert.equal(sidebar.panel.document.querySelectorAll("sidebar-tab-row").length, ROW_COUNT + 1);
});

test("a row pick clicks the row's own link once, never its delete button, and picking the header folds it", async () => {
  const run = with_sidebar(history);
  type_binding(run);
  await run.collect_here(5);
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const rows = run.target_rows();
  await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(5, rows[2]![0]!))?.ok, true);
  assert.deepEqual(sidebar.rows.map(({ main }) => main.clicks), [0, 1, 0]);
  assert.deepEqual(sidebar.rows.map(({ remove }) => remove.clicks), [0, 0, 0]);
  assert.equal(run.held(), undefined);
  type_binding(run);
  await run.collect_here(6);
  const again = run.target_rows().slice(-(1 + ROW_COUNT));
  await run.draw(6, again.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(6, again[0]![0]!))?.ok, true);
  assert.equal(sidebar.header.clicks, 1);
});

test("a row's text never goes to the extension, even with hint mode keys on", async () => {
  const run = with_sidebar(history, { ...SIDEBAR_STATE, hint_mode_keys: [] });
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  sidebar.rows.forEach(({ row }, index) => row.setAttribute("title", `Private page ${index}`));
  sidebar.rows.forEach(({ row }) => (row.text = "Private title"));
  type_binding(run);
  await run.collect_here(5);
  assert.equal(run.target_rows().length, 1 + ROW_COUNT);
  assert.deepEqual(run.pushes("chrome_hints.texts"), []);
});

test("the synced tabs panel gets labels too", async () => {
  const run = with_sidebar((firefox) => sidebar_window(firefox, { url: SYNCED_URL }));
  type_binding(run);
  assert.equal((await run.collect_here(5))?.ok, true);
  assert.equal(run.target_rows().length, 1 + ROW_COUNT);
});

test("a panel off the list, one without the system principal and an add-on's sidebar get no start", () => {
  for (const options of [{ url: "chrome://browser/content/webext-panels.xhtml" }, { url: "chrome://browser/content/places/historySidebar.xhtml" }, { system: false }]) {
    const run = with_sidebar((firefox) => sidebar_window(firefox, options));
    assert.ok(!type_binding(run)[1]!.prevented, JSON.stringify(options));
    assert.deepEqual(run.tokens(), []);
  }
});

test(";c typed in the panel's search box starts nothing", () => {
  const run = with_sidebar((firefox) => {
    const window = sidebar_window(firefox);
    window.focus(window.search);
    return window;
  });
  assert.ok(!type_binding(run).some((event) => event.prevented));
  assert.deepEqual(run.tokens(), []);
});

test("a row that has not rendered its link yet gets no label", async () => {
  const run = with_sidebar((firefox) => {
    const window = sidebar_window(firefox);
    window.rows[1]!.row.openOrClosedShadowRoot = null;
    return window;
  });
  type_binding(run);
  await run.collect_here(5);
  assert.equal(run.target_rows().length, ROW_COUNT);
});

test("the lent sidebar start takes only a whole binding of the state, with a trusted key and the focus in a labelled place", () => {
  const run = with_sidebar(history);
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { start_sidebar(args: unknown): boolean } }).page_hints();
  const event = { isTrusted: true };
  const ask = (patch: Record<string, unknown> = {}) => lent.start_sidebar({ window: run.chrome.win, event, keys: "; c", ...patch });
  assert.equal(ask({ keys: "g x" }), false);
  assert.equal(ask({ event: { isTrusted: false } }), false);
  assert.deepEqual(run.tokens(), []);
  run.chrome.focus(sidebar.search);
  assert.equal(ask(), false, "a start from the search box");
  run.chrome.focus(sidebar.rows[0]!.row);
  assert.equal(ask(), true);
  assert.equal(run.held(), "chrome_hints");
  assert.equal(run.tokens().length, 1);
});

test("chrome hints alone leave the keys of the panel alone, so the sidebar's gg is never split", () => {
  const panel = started(history);
  assert.ok(!type_binding(panel).some((event) => event.prevented));
  assert.deepEqual(panel.tokens(), []);
  assert.equal(panel.held(), undefined);
});

// A browser window with the vertical strip and the sidebar's strip state, focus on the first tab.
function strip_window(firefox: Firefox, { addresses = ["https://one.test/", "about:config"] } = {}) {
  const window = chrome_window(firefox, "navigator:browser", () => undefined);
  const strip = new Node("box", { id: "tabbrowser-tabs" });
  const tabs = addresses.map((spec, index) => Object.assign(new Node("tab", { box: box(10, 100 + index * 40, 200, 32) }), { linkedBrowser: { currentURI: { spec } } }));
  strip.append(...tabs);
  const vertical = new Node("box", { id: "vertical-tabs" });
  vertical.append(strip);
  window.root.append(vertical);
  const tab_container = { verticalMode: true, ariaFocusableItems: tabs, ariaFocusedItem: null as Node | null };
  window.win.gBrowser = Object.assign(window.win.gBrowser as object, { tabContainer: tab_container }) as never;
  window.own();
  window.focus(tabs[0]!);
  return Object.assign(window, { tabs, tab_container });
}

test("chrome hints alone leave the keys of the vertical strip alone", () => {
  const strip = started(strip_window);
  assert.ok(!type_binding(strip).some((event) => event.prevented));
  assert.deepEqual(strip.tokens(), []);
});

// Both features on one window, with the keydown listeners of the window root in the order that Firefox may call them in.
for (const order of ["chrome hints first", "sidebar first"]) {
  const make = () => {
    const run = with_sidebar(history, { ...SIDEBAR_STATE, hint_mode_keys: [] });
    if (order === "sidebar first") {
      const listeners = run.chrome.window_root.listeners.get("keydown")!;
      const handlers = [...listeners].reverse();
      listeners.clear();
      handlers.forEach((handler) => listeners.add(handler));
    }
    return run;
  };

  test(`${order}: ;c starts hints once, and the last key reaches no label until a separate label key`, async () => {
    const run = make();
    const [g, b] = type_binding(run);
    assert.ok(g!.prevented && b!.prevented);
    assert.equal(run.tokens().length, 1);
    assert.equal((await run.collect_here(5))?.ok, true);
    assert.deepEqual(run.pushes("chrome_hints.key"), [], "the B of the binding went out as a label key");
    const rows = run.target_rows();
    await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
    typed_at_focus(run, ["b"]);
    run.chrome.fire_timers();
    assert.deepEqual(run.pushes("chrome_hints.key").map((args) => args.key), ["b"]);
  });

  test(`${order}: gg moves to the first row of the panel`, () => {
    const run = make();
    run.chrome.press("g", { target: (run.chrome as never as { rows: { row: Node }[] }).rows[0]!.row, originalTarget: (run.chrome as never as { rows: { row: Node }[] }).rows[0]!.row });
    const second = typed_at_focus(run, ["g"])[0]!;
    assert.ok(second.prevented, "the second g reached the page");
    assert.deepEqual(run.tokens(), []);
    assert.equal(run.held(), undefined);
    assert.deepEqual(run.typed, []);
    run.chrome.fire_timers();
    assert.deepEqual(run.typed, ["Home"]);
  });

  test(`${order}: in the vertical strip gg moves to the first tab and ;c starts hints`, () => {
    const run = with_sidebar(strip_window, SIDEBAR_STATE);
    if (order === "sidebar first") {
      const listeners = run.chrome.window_root.listeners.get("keydown")!;
      const handlers = [...listeners].reverse();
      listeners.clear();
      handlers.forEach((handler) => listeners.add(handler));
    }
    const strip = run.chrome as unknown as ReturnType<typeof strip_window>;
    strip.tab_container.ariaFocusedItem = strip.tabs[1]!;
    assert.ok(typed_at_focus(run, ["g", "g"]).every((event) => event.prevented), "a g of gg reached Firefox");
    assert.equal(strip.tab_container.ariaFocusedItem, strip.tabs[0]);
    assert.deepEqual(run.tokens(), []);
    assert.ok(typed_at_focus(run, [";", "c"]).every((event) => event.prevented));
    assert.equal(run.tokens().length, 1);
  });
}

test("gg then B starts nothing, and a binding of three keys is kept and consumed while it matches", async () => {
  const after_gg = with_sidebar(history, { ...SIDEBAR_STATE, chrome_hint_keys: [["g", "x", "B"]] });
  typed_at_focus(after_gg, ["g", "g"]);
  assert.ok(!typed_at_focus(after_gg, ["x"])[0]!.prevented, "gg left a g held, so x joined a binding");
  assert.ok(!typed_at_focus(after_gg, ["B"])[0]!.prevented);
  assert.deepEqual(after_gg.tokens(), []);
  const run2 = with_sidebar(history);
  typed_at_focus(run2, ["g", "g"]);
  assert.ok(!typed_at_focus(run2, ["B"])[0]!.prevented, "gg then B started hints");
  assert.deepEqual(run2.tokens(), []);
  const three = with_sidebar(history, { ...SIDEBAR_STATE, chrome_hint_keys: [["g", "x", "B"]] });
  const events = typed_at_focus(three, ["g", "x", "B"]);
  assert.ok(events.every((event) => event.prevented), "a key of the binding reached another listener");
  assert.equal(three.tokens().length, 1);
  const failed = with_sidebar(history, { ...SIDEBAR_STATE, chrome_hint_keys: [["g", "x", "B"]] });
  typed_at_focus(failed, ["g", "x", "j"]);
  failed.chrome.fire_timers();
  assert.deepEqual(failed.typed, ["ArrowDown"]);
  assert.deepEqual(failed.tokens(), []);
});

test("with vertical tabs ;c in the strip labels the window's controls and a tab pick selects the tab", async () => {
  const run = with_sidebar(strip_window);
  const [g, b] = type_binding(run);
  assert.ok(g!.prevented && b!.prevented);
  assert.equal((await run.collect_here(5))?.ok, true);
  const rows = run.target_rows();
  assert.equal(rows.length, 2);
  await run.draw(5, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  assert.equal((await run.pick(5, rows[1]![0]!))?.ok, true);
  const chrome = run.chrome as unknown as { tabs: Node[]; win: { gBrowser: { selectedTab: unknown } } };
  assert.equal(chrome.win.gBrowser.selectedTab, chrome.tabs[1]);
});

test("the horizontal strip keeps its keys", () => {
  const run = with_sidebar((firefox) => {
    const window = chrome_window(firefox, "navigator:browser", () => undefined);
    const strip = new Node("box", { id: "tabbrowser-tabs" });
    const tab = new Node("tab", { box: box(10, 10, 100, 30) });
    strip.append(tab);
    window.root.append(strip);
    window.win.gBrowser = Object.assign(window.win.gBrowser as object, { tabContainer: { verticalMode: false } }) as never;
    window.own();
    window.focus(tab);
    return window;
  });
  assert.ok(!type_binding(run).some((event) => event.prevented));
});

// ---- The start key of a plain collect, with a doorhanger open: a key typed in a panel of the sidebar or in the strip went on to no page, so it starts no session that labels Allow.

const CUSTOMIZE_URL = "chrome://browser/content/sidebar/sidebar-customize.html";
const C_GROUP_TREE = { children: { c: { children: { w: "forward" } }, ";": { children: { c: "forward" } } }, line_keys: [] };

function with_doorhanger(make: Make, { sidebar_first, c_group = false }: { sidebar_first: boolean; c_group?: boolean }) {
  const run = started((firefox) => {
    const window = make(firefox);
    const panel = new Node("panel", { id: "notification-popup", state: "open", box: box(700, 80, 360, 220) });
    const prompt = new Node("popupnotification", { id: "geolocation-notification", box: box(700, 80, 360, 220) });
    prompt.setAttribute("popupid", "geolocation");
    prompt.append(new Node("moz-button", { className: "popup-notification-primary-button", box: box(900, 250) }));
    Object.assign(prompt, { notification: { timeShown: 0, mainAction: {}, secondaryActions: [] } });
    panel.append(prompt);
    window.root.append(panel);
    // A walk reads the selected tab's page.
    const page = new Node("browser", { isRemoteBrowser: true, box: box(300, 80, 900, 700) } as never);
    Object.assign(page, { currentURI: { spec: "https://page.test/" } });
    window.root.append(page);
    Object.assign(window.win.gBrowser as object, { selectedBrowser: page, getTabForBrowser: () => undefined });
    window.own();
    return window;
  }, { files: [SIDEBAR_FILE, COMMANDS_FILE], state: { ...SIDEBAR_STATE, normal_once_keys: ["<A-o>"], ...(c_group && { tree: C_GROUP_TREE }) } });
  if (sidebar_first) {
    const listeners = run.chrome.window_root.listeners.get("keydown")!;
    const handlers = [...listeners].reverse();
    listeners.clear();
    handlers.forEach((handler) => listeners.add(handler));
  }
  const plain_collect = async () => {
    const id = run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
    await settle();
    return run.reply(id);
  };
  return { ...run, plain_collect };
}
const customize = (firefox: Firefox) => sidebar_window(firefox, { url: CUSTOMIZE_URL });
const selected_page = (run: ReturnType<typeof with_doorhanger>) => (run.chrome.win.gBrowser as unknown as { selectedBrowser: Node }).selectedBrowser;
const focused_element = (run: ReturnType<typeof with_doorhanger>) => (run.chrome.win as unknown as { document: { commandDispatcher: { focusedElement: unknown } } }).document.commandDispatcher.focusedElement;
// A sidebar that holds a page of another process, as the AI chat and an add-on's sidebar do.
const remote_page_in_sidebar = (remote_type: string | null | undefined) => (firefox: Firefox) => {
  const window = sidebar_window(firefox, { url: "chrome://browser/content/genai/chat.html" });
  const page = new Node("browser", { isRemoteBrowser: true, remoteType: remote_type, box: box(0, 0, 290, 600) } as never);
  window.panel.document.documentElement.append(page);
  window.panel.own();
  window.focus(page);
  return window;
};
const NO_START_KEY = "Type the hint key to label the prompt";

for (const sidebar_first of [false, true]) {
  const order = sidebar_first ? "sidebar first" : "chrome hints first";
  for (const c_group of [false, true])
    test(`${order}, ${c_group ? "a" : "no"} c group: ;c on the Customize page is no start key for a plain collect`, async () => {
      const run = with_doorhanger(customize, { sidebar_first, c_group });
      if (c_group) {
        typed_at_focus(run, ["c"]);
        assert.equal(run.held(), "sidebar_once", "c alone started no walk, so the test proves nothing");
        typed_at_focus(run, ["Escape"]);
      }
      type_binding(run);
      assert.equal(run.held(), undefined, ";c started the walk");
      assert.equal((await run.plain_collect())?.error, NO_START_KEY);
    });

  for (const [name, make] of [["history list", history], ["strip", strip_window]] as [string, Make][])
    test(`${order}: ;c in the ${name} still starts by its token, and its keys are no start key once that start ended`, async () => {
      const answered = with_doorhanger(make, { sidebar_first });
      type_binding(answered);
      assert.equal((await answered.collect_here(5))?.ok, true);
      const run = with_doorhanger(make, { sidebar_first });
      type_binding(run);
      assert.equal(run.tokens().length, 1);
      typed_at_focus(run, ["Escape"]);
      assert.equal(run.held(), undefined);
      assert.equal((await run.plain_collect())?.error, NO_START_KEY);
    });

  test(`${order}: ;c in the page is a start key`, async () => {
    const run = with_doorhanger(history, { sidebar_first });
    run.chrome.focus(selected_page(run));
    type_binding(run);
    assert.equal((await run.plain_collect())?.ok, true);
  });

  test(`${order}: a ; typed on the Customize page and a c typed in the page are no start key`, async () => {
    const run = with_doorhanger(customize, { sidebar_first });
    typed_at_focus(run, [";"]);
    run.chrome.focus(selected_page(run));
    typed_at_focus(run, ["c"]);
    assert.equal((await run.plain_collect())?.error, NO_START_KEY);
  });

  // A crashed or unloaded browser has no process type.
  const WEB_TYPES = ["web", "webIsolated=https://chat.test", "webIsolated=http://localhost:8080^userContextId=1", "webCOOP+COEP=https://chat.test"];
  const OTHER_TYPES = ["extension", "privilegedabout", "file", "", null, undefined];
  for (const [remote_type, counts] of [...WEB_TYPES.map((type) => [type, true] as const), ...OTHER_TYPES.map((type) => [type, false] as const)])
    test(`${order}: ;c in a remote page in the sidebar of process type ${JSON.stringify(remote_type)} is ${counts ? "a" : "no"} start key`, async () => {
      const run = with_doorhanger(remote_page_in_sidebar(remote_type), { sidebar_first });
      type_binding(run);
      const reply = await run.plain_collect();
      assert.deepEqual([reply?.ok, reply?.error], counts ? [true, undefined] : [false, NO_START_KEY]);
    });

  // The sidebar takes each key of the walk, so chrome hints see them only when their listener runs first.
  test(`${order}: ;c in the walk after <A-o> on the Customize page is ${sidebar_first ? "no" : "a"} start key`, async () => {
    const run = with_doorhanger(customize, { sidebar_first, c_group: true });
    const target = focused_element(run);
    run.chrome.press("o", { altKey: true, target, originalTarget: target } as never);
    assert.equal(run.held(), "sidebar_once");
    type_binding(run);
    const reply = await run.plain_collect();
    assert.deepEqual([reply?.ok, reply?.error], sidebar_first ? [false, NO_START_KEY] : [true, undefined]);
  });
}

// ---- Page hint keys: the page tree's hint keys typed in the sidebar start the page session, and the extension names its action.

const HINT_TREE = { children: {}, hint_keys: ["f", "F", "; b", "; y", "; w", "; h", "j"] };
const PAGE_STATE = { ...SIDEBAR_STATE, page_hints: true, tree: HINT_TREE };
type Opened = { address: string; options: { inBackground: boolean; triggeringPrincipal: unknown } };

// A run whose window opens tabs, windows and copies into lists, as Firefox's own calls would.
function page_run(make: Make = history, state: Record<string, unknown> = PAGE_STATE) {
  const run = with_sidebar(make, state);
  const win = run.chrome.win as unknown as { gBrowser: Record<string, unknown>; private_window?: boolean };
  const opened: Opened[] = [];
  const windows: unknown[][] = [];
  const copied: string[] = [];
  const selected = { userContextId: 0 };
  Object.assign(win.gBrowser, { selectedTab: selected, addTab: (address: string, options: Opened["options"]) => (opened.push({ address, options }), { opened: address }) });
  Object.assign(win, { openLinkIn: (...args: unknown[]) => void windows.push(args) });
  run.firefox.Components.classes["@mozilla.org/widget/clipboardhelper;1"] = { getService: () => ({ copyString: (text: string) => copied.push(text) }) };
  Object.assign(run.firefox.Services.scriptSecurityManager as object, { createNullPrincipal: (attrs: unknown) => ({ null_principal: attrs }) });
  const wants = () => run.pushes("page_hints.want");
  const collect = async (session: number, action: string, more: Record<string, unknown> = {}, start = wants().at(-1)?.start as number) => {
    const id = run.send("page_hints.collect", { session, start, action, colors: "", ...more });
    await settle();
    return run.reply(id);
  };
  const rows = (session: number) => run.pushes("chrome_hints.targets").filter((args) => args.session === session).flatMap((args) => JSON.parse(args.targets as string) as number[][]);
  // Labels the targets a, b, c in order and types the label of the one at `index`, once the labels have shown a while.
  const pick_at = async (session: number, index: number, { typed = true, before_pick = () => undefined as void } = {}) => {
    const labelled = rows(session).map(([id], at) => [id!, String.fromCharCode(97 + at)] as [number, string]);
    await run.draw(session, labelled);
    run.chrome.clock.now += 301;
    if (typed) typed_at_focus(run, [labelled[index]![1]]);
    before_pick();
    return run.pick(session, labelled[index]![0]!);
  };
  const take_picked = (session: number) => {
    const picked = (run.firefox.Services.desertfox_browser_module as { take_picked_links(tag: number, tab?: unknown): unknown }).take_picked_links(session, selected);
    return picked === undefined ? undefined : plain(picked);
  };
  return { ...run, win, opened, windows, copied, selected, wants, collect, rows, pick_at, take_picked };
}

test("F in the history list asks the extension for the key's action, holds the keys, and the new tab collect labels only the rows with a web address", async () => {
  const run = page_run((firefox) => {
    const window = sidebar_window(firefox);
    Object.assign(window.rows[1]!.main, { href: "about:preferences" });
    return window;
  });
  const [key] = typed_at_focus(run, ["F"]);
  assert.ok(key!.prevented);
  assert.deepEqual(run.wants().map(({ keys, count }) => ({ keys, count })), [{ keys: "F", count: 0 }]);
  assert.deepEqual(run.tokens(), [], "the page key went out as a ;c start");
  assert.equal(run.held(), "chrome_hints");
  assert.equal((await run.collect(5, "tab"))?.ok, true);
  assert.deepEqual(run.rows(5).map((row) => row[2]), [130, 210], "the header, the about: row or a row below the view got a label");
  assert.equal((await run.pick_at(5, 1))?.ok, true);
  assert.deepEqual(plain(run.opened.map(({ address, options }) => [address, options.inBackground, options.triggeringPrincipal])), [["https://row110.test/", false, { null_principal: { userContextId: 0 } }]]);
  assert.deepEqual(run.win.gBrowser.selectedTab, { opened: "https://row110.test/" });
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  assert.deepEqual(sidebar.rows.map(({ main }) => main.clicks), [0, 0, 0], "a new tab pick also clicked the row");
  assert.equal(JSON.stringify(run.from_module()).includes("row110"), false, "the address crossed to the extension");
  assert.deepEqual(run.pushes("chrome_hints.texts"), []);
});

test("a background tab leaves the selected tab, a window pick opens a new window with the window's privacy, and both need the typed label", async () => {
  const background = page_run();
  typed_at_focus(background, [";", "b"]);
  assert.equal(background.wants().at(-1)?.keys, "; b");
  assert.equal((await background.collect(5, "background"))?.ok, true);
  assert.equal((await background.pick_at(5, 0, { typed: false }))?.error, "The keys typed do not name this hint");
  assert.deepEqual(background.opened, []);
  typed_at_focus(background, [";", "b"]);
  assert.equal((await background.collect(6, "background"))?.ok, true);
  assert.equal((await background.pick_at(6, 2))?.ok, true);
  assert.deepEqual((plain(background.opened) as Opened[]).map(({ address, options }) => [address, options.inBackground]), [["https://row110.test/", true]]);
  assert.equal(background.win.gBrowser.selectedTab, background.selected);

  const window = page_run();
  typed_at_focus(window, [";", "w"]);
  assert.equal((await window.collect(5, "window"))?.ok, true);
  // Set only at the pick: a private window without the extension's private grant takes no key at all.
  assert.equal((await window.pick_at(5, 0, { before_pick: () => void (window.win.private_window = true) }))?.ok, true);
  assert.deepEqual(plain(window.windows), [["https://row30.test/", "window", { triggeringPrincipal: { null_principal: { userContextId: 0 } }, userContextId: 0, private: true }]]);
  assert.deepEqual(window.opened, []);
});

test("a yank leaves the row's address alone with an empty text for page_links.read, and an older extension's yank is copied here", async () => {
  const run = page_run();
  typed_at_focus(run, [";", "y"]);
  assert.equal((await run.collect(5, "yank", { filter: "links" }))?.ok, true);
  assert.equal(run.take_picked(5), undefined, "the collect left a pick behind");
  assert.equal((await run.pick_at(5, 1))?.ok, true);
  assert.deepEqual(run.copied, [], "a copy with a filter went through the clipboard helper");
  assert.deepEqual(run.take_picked(5), [["https://row70.test/", ""]]);
  assert.equal(run.take_picked(5), undefined, "the pick stayed after a read");
  assert.deepEqual(run.pushes("chrome_hints.texts"), [], "a row's text went to the extension");

  const older = page_run();
  typed_at_focus(older, [";", "y"]);
  assert.equal((await older.collect(5, "yank"))?.ok, true);
  assert.equal((await older.pick_at(5, 0))?.ok, true);
  assert.deepEqual(older.copied, ["https://row30.test/"]);
});

test("a row whose link left the web between the collect and the pick opens nothing", async () => {
  const run = page_run();
  typed_at_focus(run, ["F"]);
  await run.collect(5, "tab");
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  Object.assign(sidebar.rows[0]!.main, { href: "javascript:alert(1)" });
  assert.equal((await run.pick_at(5, 0))?.error, "The link has no web address");
  assert.deepEqual(run.opened, []);
});

test("follow labels every row and the header as ;c does, and a pick clicks the row's link", async () => {
  const run = page_run();
  typed_at_focus(run, ["f"]);
  assert.equal((await run.collect(5, "follow", { filter: "links" }))?.ok, true);
  assert.equal(run.rows(5).length, 1 + ROW_COUNT);
  assert.equal((await run.pick_at(5, 2))?.ok, true);
  const sidebar = run.chrome as unknown as ReturnType<typeof history>;
  assert.deepEqual(sidebar.rows.map(({ main }) => main.clicks), [0, 1, 0]);
  assert.deepEqual(run.opened, []);
});

test("a hover, a focus, a text copy, a picture copy, a download, an image or a field hint is refused in the sidebar and gives the keys back", async () => {
  for (const [action, filter] of [["hover", "links"], ["focus", "inputs"], ["copy_text", "every"], ["download", "links"], ["double_click", "every"], ["tab", "images"], ["follow", "inputs"], ["copy_image", "images"]]) {
    const run = page_run();
    typed_at_focus(run, [";", "h"]);
    assert.deepEqual(await run.collect(5, action!, { filter }), { v: 1, reply_to: "r0", ok: false, error: "This hint does not run in the sidebar" }, `${action} ${filter}`);
    assert.deepEqual(run.rows(5), []);
    assert.equal(run.held(), undefined, `${action} kept the window's keys`);
  }
});

test("a page key starts nothing with page hints off, from the search box, untrusted, off the tree's list or in a panel off the list", () => {
  const off = page_run(history, { ...PAGE_STATE, page_hints: false });
  assert.ok(!typed_at_focus(off, ["F"])[0]!.prevented);
  assert.deepEqual(off.wants(), []);
  const no_list = page_run(history, { ...PAGE_STATE, tree: { children: {}, hint_keys: "F" } });
  assert.ok(!typed_at_focus(no_list, ["F"])[0]!.prevented);
  const search = page_run((firefox) => {
    const window = sidebar_window(firefox);
    window.focus(window.search);
    return window;
  });
  assert.ok(!typed_at_focus(search, ["F"])[0]!.prevented);
  assert.deepEqual(search.wants(), []);
  const addon = page_run((firefox) => sidebar_window(firefox, { url: "chrome://browser/content/webext-panels.xhtml" }));
  assert.ok(!typed_at_focus(addon, ["F"])[0]!.prevented);
  assert.deepEqual(addon.wants(), []);
  const run = page_run();
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { start_sidebar_page(args: unknown): boolean } }).page_hints();
  const ask = (patch: Record<string, unknown> = {}) => lent.start_sidebar_page({ window: run.chrome.win, event: { isTrusted: true }, keys: "F", count: 0, ...patch });
  assert.equal(ask({ event: { isTrusted: false } }), false);
  assert.equal(ask({ keys: "; x" }), false, "a key path off the tree's list");
  assert.equal(ask({ count: "1" }), false);
  assert.deepEqual(run.wants(), []);
  assert.equal(ask(), true);
});

test("a sidebar row on the same key as a hint key wins, and a sidebar start's token opens no chrome session", async () => {
  const run = page_run();
  assert.ok(typed_at_focus(run, ["j"])[0]!.prevented);
  run.chrome.fire_timers();
  assert.deepEqual(run.typed, ["ArrowDown"]);
  assert.deepEqual(run.wants(), []);
  // The typed arrow's own turn ends on a timer too.
  run.chrome.fire_timers();
  typed_at_focus(run, ["F"]);
  assert.equal((await run.collect_here(5, run.wants()[0]!.start as number))?.error, "The hint key is stale");
});

test("a collect after the focus left the panel opens nothing", async () => {
  const run = page_run();
  typed_at_focus(run, ["F"]);
  run.chrome.focus(new Node("browser"));
  assert.equal((await run.collect(5, "tab"))?.error, "The sidebar changed");
  assert.equal(run.held(), undefined);
});

test("in the vertical strip a new tab pick labels only the tabs with a web address and opens the tab's page", async () => {
  const run = page_run((firefox) => strip_window(firefox, { addresses: ["https://one.test/", "about:config", "https://two.test/"] }));
  typed_at_focus(run, ["F"]);
  assert.equal(run.wants().length, 1);
  assert.equal((await run.collect(5, "tab"))?.ok, true);
  assert.deepEqual(run.rows(5).map((row) => row[2]), [100, 180]);
  assert.equal((await run.pick_at(5, 1))?.ok, true);
  assert.deepEqual(run.opened.map(({ address }) => address), ["https://two.test/"]);
});
