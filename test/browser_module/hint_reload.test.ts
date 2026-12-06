// The reload (`r`) of hint sessions over Firefox's own UI (browser_module/desertfox-chrome-hints.js): which surfaces read again and which never do.
// The page sessions, the late read and the races are in page_hints.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { key_event } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";
import { Node } from "./chrome_dom.ts";
import { STATE, box, browser_with_dialog, browser_with_results, button, chrome_window, library, page_info, plain, settle, started } from "./chrome_windows.ts";
import type { Firefox } from "./chrome_windows.ts";

const RELOAD_STATE = { ...STATE, hint_reload: true, hint_mode_keys: [] };
const PRINT_URL = "chrome://global/content/print.html";
const PREFERENCES_DIALOG = "chrome://browser/content/preferences/dialogs/fonts.xhtml";

type Run = ReturnType<typeof started>;
type Print = ReturnType<typeof browser_with_dialog>;

// Labels the targets a, b, c, ... in order, with the key line, and waits until a key counts.
async function label_all(run: Run, session = 5) {
  const rows = run.target_rows();
  await run.draw(session, rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]), 1, { key_line: 1, reload: 1 });
  run.chrome.clock.now += 301;
  return rows;
}
const value_of = (reply: unknown) => (plain(reply ?? null) as { value?: string } | null)?.value;
const ask = async (run: Run, read = 1) => {
  run.chrome.press("r");
  return value_of(await run.reload(5, read));
};
const key_line_of = (run: Run) => run.chrome.root.descendants().flatMap((host) => host.shadow?.descendants() ?? []).find((node) => node.className === "desertfox-hint-keys")?.textContent;

async function here(make: (firefox: Firefox) => ReturnType<typeof chrome_window>, state: unknown = RELOAD_STATE) {
  const run = started(make, { state });
  run.type_binding();
  assert.equal((await run.collect_here(5))?.ok, true);
  return run;
}

test("a collect of the window reads its buttons again: the ids stay, a new button joins, and one that went leaves", async () => {
  const run = started((firefox) => chrome_window(firefox, "navigator:browser", (root) => root.append(nav_bar())), { state: RELOAD_STATE });
  const nav = run.chrome.root.children[0]!;
  run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
  await settle();
  const [back, reload] = await label_all(run);
  assert.match(key_line_of(run) ?? "", /r: reload$/);
  nav.children.splice(0, 1);
  const extra = Object.assign(button("extra-button", 200), { ownerDocument: nav.ownerDocument });
  nav.append(extra);
  assert.equal(await ask(run), "sent");
  const rows = run.read_rows(5, 1);
  assert.deepEqual(rows.map((row) => row[1]), [80, 200]);
  assert.equal(rows[0]![0], reload![0]);
  await run.draw(5, rows.map(([id], index) => [id!, "sd"[index]!]), 2, { read: 1 });
  run.chrome.press("d");
  assert.equal((await run.pick(5, rows[1]![0]!))?.ok, true);
  assert.equal(extra.clicks, 1);
  assert.notEqual(back![0], rows[0]![0]);
});

test("a session over Firefox's own buttons leads no row, so its targets and its reads carry no `first`", async () => {
  const run = started((firefox) => chrome_window(firefox, "navigator:browser", (root) => root.append(nav_bar())), { state: RELOAD_STATE });
  run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
  await settle();
  await label_all(run);
  assert.equal(await ask(run), "sent");
  const sent = run.pushes("chrome_hints.targets");
  assert.ok(sent.length >= 2, "the start and the read each sent targets");
  assert.ok(sent.every((args) => !("first" in args)));
});

function nav_bar() {
  const bar = new Node("toolbar", { id: "nav-bar", box: box(0, 0, 1200, 40) });
  bar.append(button("back-button", 10), button("other-button", 80));
  return bar;
}

test("in a session that spells no keys a dropped read's draw and one that mixes two reads show nothing", async () => {
  const run = started((firefox) => chrome_window(firefox, "navigator:browser", (root) => root.append(nav_bar())), { state: RELOAD_STATE });
  run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
  await settle();
  const [first, second] = (await label_all(run)).map(([id]) => id!) as [number, number];
  const shown = () => run.chrome.labels().map((label) => label.text).slice(-2);
  await ask(run);
  const part = async (index: number, row: [number, string], more: Record<string, unknown>) => {
    run.send("chrome_hints.draw", { session: 5, gen: 2, part: index, parts: 2, typed: "", labels: JSON.stringify([row]), ...more });
    await settle();
  };
  await part(0, [first, "s"], { read: 1 });
  await part(1, [second, "d"], {});
  assert.deepEqual(shown(), ["a", "b"]);
  run.chrome.press("z");
  await run.draw(5, [[first, "s"], [second, "d"]], 3, { read: 1 });
  assert.deepEqual(shown(), ["a", "b"]);
});

test("a collect with no key of the user's never labels a control that grants, after a reload too", async () => {
  for (const tag of ["button", "moz-button"]) await never_labels_bar_button(tag);
});

async function never_labels_bar_button(tag: string) {
  const run = started((firefox) => chrome_window(firefox, "navigator:browser", (root) => root.append(nav_bar())), { state: RELOAD_STATE });
  run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
  await settle();
  await label_all(run);
  const bar = new Node("notification-message", { box: box(0, 60, 1200, 40) });
  bar.append(Object.assign(button("bar-allow", 300, 65, tag), { className: "notification-button" }));
  bar.setAttribute("value", "popup-blocked");
  run.chrome.root.append(bar);
  run.chrome.own();
  assert.equal(await ask(run), "sent");
  assert.deepEqual(run.read_rows(5, 1).map((row) => row[1]), [10, 80], `the bar's ${tag} got a label`);
}

test("the Library, Page Info and a settings sub-dialog read again", async () => {
  for (const [what, make] of [["the Library", library], ["Page Info", page_info], ["a settings dialog", (firefox: Firefox) => browser_with_dialog(firefox, { url: PREFERENCES_DIALOG })]] as const) {
    const run = await here(make as (firefox: Firefox) => ReturnType<typeof chrome_window>);
    const rows = await label_all(run);
    assert.match(key_line_of(run) ?? "", /r: reload$/, what);
    assert.equal(await ask(run), "sent", what);
    assert.deepEqual(run.read_rows(5, 1), rows, what);
  }
});

test("a dialog the focus left has no place to read, so r ends the session", async () => {
  const run = await here((firefox) => browser_with_dialog(firefox, { url: PREFERENCES_DIALOG }));
  await label_all(run);
  run.chrome.focus(new Node("browser", { isRemoteBrowser: true } as never));
  run.chrome.press("r");
  assert.equal((await run.reload(5, 1))?.ok, false);
  assert.equal(run.held(), undefined);
});

test("the print dialog reads again, and Print still waits for Enter", async () => {
  const make = (firefox: Firefox) => {
    const window = browser_with_dialog(firefox, { url: PRINT_URL });
    Object.assign(window.dialog_doc.document, { nodePrincipal: { isSystemPrincipal: true } });
    return window;
  };
  const run = started(make, { state: RELOAD_STATE });
  const chrome = run.chrome as unknown as Print;
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { start_print(args: object): boolean } }).page_hints();
  assert.equal(lent.start_print({ window: chrome.win, event: key_event("c", { isTrusted: true } as Partial<FakeEvent>), keys: "; c" }), true);
  assert.equal((await run.collect_here(5))?.ok, true);
  await label_all(run);
  assert.equal(await ask(run), "sent");
  const rows = run.read_rows(5, 1);
  await run.draw(5, rows.map(([id], index) => [id!, "sdfgh"[index]!]), 2, { read: 1 });
  chrome.clock.now += 301;
  const at = rows.findIndex(([, left]) => left === 500);
  chrome.press("sdfgh"[at]!);
  assert.equal((await run.pick(5, rows[at]![0]!))?.ok, true);
  assert.equal(chrome.accept.clicks, 0, "a control of the print dialog was clicked at once after a reload");
  assert.equal(run.held(), "chrome_hints", "nothing waits for Enter");
  chrome.clock.now += 1000;
  chrome.press("Enter");
  assert.equal(chrome.accept.clicks, 1);
});

// Each panel with the kind of control its labels take.
const DECLINING_PANELS = [["notification-popup", "moz-button"], ["downloadsPanel", "richlistitem"], ["permission-popup", "button"], ["trustpanel-popup", "button"], ["identity-popup", "button"], ["protections-popup", "button"], ["editBookmarkPanel", "button"], ["editBookmarkPanel", "moz-button"], ["tab-group-editor", "moz-button"], ["tab-group-editor", "moz-visual-picker-item"]] as const;
const DIALOGS = "chrome://browser/content/preferences/dialogs/";
const DECLINING_DIALOGS = ["chrome://mozapps/content/handling/permissionDialog.xhtml", "chrome://pippki/content/clientauthask.xhtml", `${DIALOGS}permissions.xhtml`, `${DIALOGS}sitePermissions.xhtml`, `${DIALOGS}siteDataSettings.xhtml`, `${DIALOGS}siteDataRemoveSelected.xhtml`, "chrome://browser/content/sanitize_v2.xhtml"];

async function never_reads(run: Run, what: string) {
  const rows = await label_all(run);
  assert.ok(rows.length > 0, what);
  assert.doesNotMatch(key_line_of(run) ?? "", /r: reload/, what);
  assert.equal(await ask(run), "none", what);
  assert.deepEqual(run.read_rows(5, 1), [], what);
  assert.equal(run.held(), "chrome_hints", `${what}: r ended the session`);
}

test("a panel that can grant or delete and the downloads panel never read again", async () => {
  for (const [id, control] of DECLINING_PANELS) {
    const run = await here((firefox) => {
      const panel = new Node("panel", { id, state: "open", box: box(700, 80, 360, 220) });
      const inside = new Node(id === "notification-popup" ? "popupnotification" : "vbox", { box: box(700, 80, 360, 220) });
      const first = new Node(control, { box: box(720, 100) });
      inside.append(first);
      panel.append(inside);
      const window = chrome_window(firefox, "navigator:browser", (root) => root.append(button("reload-button", 10), panel));
      if (id === "tab-group-editor") {
        const find = window.win as unknown as { document: { querySelectorAll(selector: string): unknown[] } };
        const plain_find = find.document.querySelectorAll.bind(find.document);
        find.document.querySelectorAll = (selector) => (selector.startsWith("#tab-group-editor >") ? [panel] : plain_find(selector));
      }
      window.focus(first);
      return window;
    });
    await never_reads(run, id);
  }
});

test("a login prompt, a dialog that can grant and the file window never read again", async () => {
  for (const prompt_type of ["promptUserAndPass", "promptPassword", "confirm"]) await never_reads(await here((firefox) => browser_with_dialog(firefox, { prompt_type })), prompt_type);
  for (const url of DECLINING_DIALOGS) await never_reads(await here((firefox) => browser_with_dialog(firefox, { url })), url);
  const file_window = await here((firefox) => {
    const accept = button("accept", 300, 300, "button");
    const window = chrome_window(firefox, "", (root) => root.append(accept));
    (window.win as unknown as { document: { documentURI: string } }).document.documentURI = "chrome://mozapps/content/downloads/unknownContentType.xhtml";
    window.focus(accept);
    return window;
  });
  await never_reads(file_window, "the file window");
});

test("bookmark properties, where nothing can grant, reads again", async () => {
  const run = await here((firefox) => browser_with_dialog(firefox, { url: "chrome://browser/content/places/bookmarkProperties.xhtml" }));
  await label_all(run);
  assert.match(key_line_of(run) ?? "", /r: reload$/);
  assert.equal(await ask(run), "sent");
});

test("in a session that spells no keys one r allows one reload, and an r inside a label none", async () => {
  const run = started((firefox) => chrome_window(firefox, "navigator:browser", (root) => root.append(nav_bar())), { state: RELOAD_STATE });
  run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
  await settle();
  const rows = run.target_rows();
  await run.draw(5, rows.map(([id], index) => [id!, ["as", "d"][index]!]));
  run.chrome.press("a");
  assert.equal(await ask(run), "none");
  run.chrome.press("Backspace");
  assert.equal(await ask(run), "sent");
  run.chrome.clock.now += 300;
  assert.equal(value_of(await run.reload(5, 2)), "none");
});

test("a reload that comes in one write with the session's end reads nothing", async () => {
  const run = started((firefox) => chrome_window(firefox, "navigator:browser", (root) => root.append(nav_bar())), { state: RELOAD_STATE });
  run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
  await settle();
  await label_all(run);
  run.chrome.press("r");
  const message = (id: string, kind: string, args: object) => ({ v: 1, id, kind, args: { session: 5, ...args }, sent_at: Date.now() });
  run.firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [message("both1", "chrome_hints.reload", { read: 1 }), message("both2", "chrome_hints.clear", {})]);
  await settle();
  assert.equal(run.held(), undefined);
  assert.deepEqual(run.read_rows(5, 1), []);
});

test("a rapid copy in the address bar's results has no late read", async () => {
  const state = { ...RELOAD_STATE, page_hints: true, tree: { children: {}, hint_keys: ["; Y"] } };
  const run = started((firefox) => browser_with_results(firefox), { state });
  const chrome = run.chrome as unknown as ReturnType<typeof browser_with_results>;
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { start_urlbar_page(args: object): boolean } }).page_hints();
  assert.equal(lent.start_urlbar_page({ window: chrome.win, event: key_event("Y"), keys: "; Y", count: 0 }), true);
  run.send("page_hints.collect", { session: 5, start: run.pushes("page_hints.want").at(-1)!.start, action: "yank", colors: "", filter: "links", rapid: 1 });
  await settle();
  const rows = await label_all(run);
  run.chrome.press("a");
  assert.equal((await run.pick(5, rows[0]![0]!))?.ok, true);
  assert.equal(run.held(), "chrome_hints", "the session is not rapid");
  // One more row with a web address, so a read would find another set.
  Object.assign(chrome.script_main.parentNode!, { result: { payload: { url: "https://new.example/" } } });
  run.chrome.pass_time(250);
  await settle();
  assert.deepEqual(run.read_rows(5, 1), []);
});

test("an open panel that does not grant reads its rows again, and one that closed or slid to another view has no place to read", async () => {
  const open = () =>
    here((firefox) => {
      const panel = new Node("panel", { id: "unified-extensions-panel", state: "open", box: box(700, 40, 400, 400) });
      const first = new Node("toolbarbutton", { id: "first", box: box(710, 60) });
      panel.append(first);
      const window = chrome_window(firefox, "navigator:browser", (root) => root.append(button("reload-button", 10), panel));
      window.focus(first);
      return Object.assign(window, { panel });
    });
  const run = await open();
  const [first] = await label_all(run);
  const panel = (run.chrome as unknown as { panel: Node }).panel;
  const second = new Node("toolbarbutton", { id: "second", box: box(710, 100) });
  panel.append(second);
  run.chrome.own();
  assert.equal(await ask(run), "sent");
  assert.deepEqual(run.read_rows(5, 1).map((row) => row[2]), [60, 100]);
  assert.equal(run.read_rows(5, 1)[0]![0], first![0]);

  const gone = await open();
  await label_all(gone);
  Object.assign((gone.chrome as unknown as { panel: Node }).panel, { state: "hiding" });
  gone.chrome.press("r");
  assert.equal((await gone.reload(5, 1))?.ok, false);
  assert.equal(gone.held(), undefined);

  const slid = await open();
  await label_all(slid);
  const view = new Node("panelview", { id: "other-view", box: box(700, 40, 400, 400) });
  view.setAttribute("visible", "true");
  view.append(new Node("toolbarbutton", { id: "in-view", box: box(710, 60) }));
  (slid.chrome as unknown as { panel: Node }).panel.append(view);
  slid.chrome.own();
  slid.chrome.press("r");
  assert.equal((await slid.reload(5, 1))?.ok, false);
  assert.equal(slid.held(), undefined);
});

test("the address bar's results read again, and a link session there keeps to the rows with a web address", async () => {
  const state = { ...RELOAD_STATE, page_hints: true, tree: { children: {}, hint_keys: ["f", "F"] } };
  const run = started((firefox) => browser_with_results(firefox), { state });
  const chrome = run.chrome as unknown as ReturnType<typeof browser_with_results>;
  const lent = (run.firefox.Services.desertfox_browser_module as { page_hints(): { start_urlbar(args: object): boolean; start_urlbar_page(args: object): boolean } }).page_hints();
  assert.equal(lent.start_urlbar({ window: chrome.win, event: key_event("c"), keys: "; c" }), true);
  assert.equal((await run.collect_here(5))?.ok, true);
  const rows = await label_all(run);
  chrome.bookmark_main.visible = false;
  assert.equal(await ask(run), "sent");
  assert.deepEqual(run.read_rows(5, 1), rows.slice(1));
  run.chrome.press("Escape");

  assert.equal(lent.start_urlbar_page({ window: chrome.win, event: key_event("F"), keys: "F", count: 0 }), true);
  chrome.bookmark_main.visible = true;
  run.send("page_hints.collect", { session: 6, start: run.pushes("page_hints.want").at(-1)!.start, action: "tab", colors: "" });
  await settle();
  const session_rows = run.pushes("chrome_hints.targets").filter((args) => args.session === 6).flatMap((args) => JSON.parse(args.targets as string) as number[][]);
  await run.draw(6, session_rows.map(([id], index) => [id!, String.fromCharCode(97 + index)]));
  run.chrome.clock.now += 301;
  run.chrome.press("r");
  assert.equal(value_of(await run.reload(6, 1)), "sent");
  assert.deepEqual(run.read_rows(6, 1), session_rows);
  assert.deepEqual(run.read_rows(6, 1).map(([, left, top]) => [left, top]), [[chrome.bookmark_main.box.left, chrome.bookmark_main.box.top]], "the reload took more or less than the row with a web address");
});
