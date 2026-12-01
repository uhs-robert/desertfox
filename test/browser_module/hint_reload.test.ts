// The reload (`r`) of hint sessions over Firefox's own UI (browser_module/desertfox-chrome-hints.js): which surfaces read again and which never do.
// The page sessions, the late read and the races are in page_hints.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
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
  const run = started((firefox) => chrome_window(firefox, "navigator:browser", (root) => root.append(nav_bar())), { state: RELOAD_STATE });
  run.send("chrome_hints.collect", { session: 5, window_id: run.chrome.id, colors: "" });
  await settle();
  await label_all(run);
  const bar = new Node("notification-message", { box: box(0, 60, 1200, 40) });
  bar.append(Object.assign(button("bar-allow", 300, 65, "button"), { className: "notification-button" }));
  bar.setAttribute("value", "popup-blocked");
  run.chrome.root.append(bar);
  run.chrome.own();
  assert.equal(await ask(run), "sent");
  assert.deepEqual(run.read_rows(5, 1).map((row) => row[1]), [10, 80], "the bar's button got a label");
});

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
  const accept = run.read_rows(5, 1).find(([, left]) => left === 500)!;
  await run.draw(5, run.read_rows(5, 1).map(([id], index) => [id!, "sdfgh"[index]!]), 2, { read: 1 });
  chrome.clock.now += 301;
  chrome.press("sdfgh"[run.read_rows(5, 1).indexOf(accept)] ?? "s");
  const at = run.read_rows(5, 1).findIndex(([id]) => id === accept[0]);
  chrome.press("sdfgh"[at]!);
  await run.pick(5, accept[0]!);
  assert.equal(chrome.accept.clicks, 0, "a control of the print dialog was clicked at once after a reload");
});

test("a login prompt, a prompt panel that grants and the downloads panel never read again, and their key line does not offer it", async () => {
  const login = await here((firefox) => browser_with_dialog(firefox, { prompt_type: "promptUserAndPass" }));
  await label_all(login);
  assert.doesNotMatch(key_line_of(login) ?? "", /r: reload/);
  assert.equal(await ask(login), "none");
  assert.equal(login.held(), "chrome_hints", "r ended the session");

  for (const [id, control] of [["notification-popup", "moz-button"], ["permission-popup", "button"], ["downloadsPanel", "richlistitem"]] as const) {
    const run = await here((firefox) => {
      const panel = new Node("panel", { id, state: "open", box: box(700, 80, 360, 220) });
      const inside = new Node(id === "notification-popup" ? "popupnotification" : "vbox", { box: box(700, 80, 360, 220) });
      const first = new Node(control, { box: box(720, 100) });
      inside.append(first);
      panel.append(inside);
      const window = chrome_window(firefox, "navigator:browser", (root) => root.append(button("reload-button", 10), panel));
      window.focus(first);
      return window;
    });
    await label_all(run);
    assert.equal(await ask(run), "none", id);
    assert.deepEqual(run.read_rows(5, 1), [], id);
    assert.equal(run.held(), "chrome_hints", id);
  }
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
});
