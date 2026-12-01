import assert from "node:assert/strict";
import { test } from "node:test";
import { create_cmdline_service } from "../../src/background/cmdline_service.ts";
import { PANEL_FRAME_ID } from "../../src/background/cmdline_panel.ts";
import { create_surface_line } from "../../src/background/surface_line.ts";
import { create_surface_rows, surface_frame_of } from "../../src/background/surfaces.ts";

const ID = "desertfox@test";
const OWN = "moz-extension://own/";
const PAGE = `${OWN}cmdline.html`;
const SURFACE = 42;
const FRAME = surface_frame_of(SURFACE);
const LINE = { id: ID, url: PAGE, documentId: "line-1" };
const TAB = { tab_id: 7, window_id: 3, incognito: false, url: "https://example.org/", index: 0 };
const from_panel = (frameId = FRAME, windowId = 3, incognito = false) => ({ frameId, url: "moz-extension://vault/", tab: { id: 7, windowId, incognito } });

function make({ tabs = [TAB] } = {}) {
  const data = new Map<string, unknown>();
  const session = {
    get: async (key: string) => (data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}),
    set: async (items: Record<string, unknown>) => Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => [keys].flat().forEach((key) => data.delete(key)),
  };
  const rows = create_surface_rows(session as never);
  const state = { tabs, on: true, tickets: 0 };
  const line = create_surface_line({
    session: session as never,
    extension_id: ID,
    page_url: PAGE,
    new_ticket: () => `ticket-${++state.tickets}`,
    live_surface: async (surface) => (state.on ? rows.live_of(surface) : undefined),
    active_tab: async (window_id) => state.tabs.find((tab) => tab.window_id === window_id),
    line_data: async (tab, mode) => ({ for: tab.tab_id, mode }) as never,
  });
  const enter = (document_id: number, surface = SURFACE, window_id = 3) => rows.enter(surface, { kind: "sidebar", document_id, window_id });
  return { line, rows, data, session, state, enter };
}
const opened = async (env = make()) => {
  await env.enter(5);
  assert.deepEqual(await env.line.open(await env.line.issue(from_panel()), LINE, "normal"), { for: 7, mode: "normal" });
  return env;
};
const bound = async ({ line }: ReturnType<typeof make>) => [await line.asker_of(LINE), await line.is_opener(FRAME)];
const NOT_BOUND = [undefined, false];

test("a line of a panel is bound to the document that redeemed its ticket, and acts on the tab that the panel's window shows at each use", async () => {
  const env = await opened();
  const asker = { kind: "surface", tab_id: 7, frame_id: FRAME, window_id: 3, incognito: false, from_addon: true };
  assert.deepEqual(await bound(env), [asker, true]);
  env.state.tabs = [{ ...TAB, tab_id: 8 }];
  assert.deepEqual(await env.line.asker_of(LINE), { ...asker, tab_id: 8 });
  assert.equal(await env.line.is_opener(surface_frame_of(43)), false, "another panel");
  for (const frame_id of [PANEL_FRAME_ID, 0, 1, -2]) assert.equal(await env.line.is_opener(frame_id), false, String(frame_id));
});

test("only a frame of a live panel gets a ticket, for the window its row names", async () => {
  const { line, enter, rows, data } = make();
  assert.equal(await line.issue(from_panel()), undefined, "no row");
  await enter(5);
  for (const sender of [{ ...from_panel(), frameId: undefined }, from_panel(0), from_panel(PANEL_FRAME_ID), from_panel(-2), from_panel(surface_frame_of(43)), from_panel(FRAME, 4), { frameId: FRAME, url: PAGE }]) {
    assert.equal(await line.issue(sender), undefined, JSON.stringify(sender));
  }
  await rows.leave(SURFACE, 5);
  assert.equal(await line.issue(from_panel()), undefined, "its document left");
  assert.equal(data.has("desertfox_browser_module_surface_lines"), false);
});

test("each field of the sender wrong alone opens nothing and is no asker", async () => {
  const wrong: Record<string, unknown>[] = [
    { id: "other@example" },
    { id: undefined },
    { tab: { id: 7, windowId: 3, incognito: false } },
    { tab: {} },
    ...["?x=/home.html", "?", "#", "#x", "/", "%2f"].map((end) => ({ url: PAGE + end })),
    ...["%63mdline.html", "/cmdline.html", "CMDLINE.html", "x/../cmdline.html", "home.html", "help.html", ""].map((path) => ({ url: OWN + path })),
    { url: "moz-extension://vault/cmdline.html" },
    { url: undefined },
  ];
  for (const patch of [...wrong, { documentId: undefined }, { documentId: "" }, { documentId: 5 }]) {
    const env = make();
    await env.enter(5);
    const ticket = await env.line.issue(from_panel());
    assert.equal(await env.line.open(ticket, { ...LINE, ...patch } as never, "normal"), undefined, JSON.stringify(patch));
    assert.deepEqual(await env.line.asker_of({ ...LINE, ...patch } as never), undefined);
    assert.equal(await env.line.is_opener(FRAME), false);
  }
  const env = await opened();
  for (const patch of [...wrong, { documentId: "line-2" }, { documentId: undefined }]) assert.equal(await env.line.asker_of({ ...LINE, ...patch } as never), undefined, JSON.stringify(patch));
});

test("a copy of the line page that redeemed nothing gets nothing, also while a line is open", async () => {
  const env = await opened();
  const copy = { ...LINE, documentId: "copy-1" };
  for (const ticket of ["ticket-1", "ticket-2", "", undefined, 5, "__proto__"]) assert.equal(await env.line.open(ticket, copy, "normal"), undefined, String(ticket));
  assert.equal(await env.line.asker_of(copy), undefined);
  assert.notEqual(await env.line.asker_of(LINE), undefined, "the guesses end nothing");
});

test("a ticket works once, and a newer one ends the older and its line", async () => {
  const env = make();
  await env.enter(5);
  const [first, second] = [await env.line.issue(from_panel()), await env.line.issue(from_panel())];
  assert.equal(await env.line.open(first, LINE, "normal"), undefined, "replaced");
  const results = await Promise.all([env.line.open(second, LINE, "normal"), env.line.open(second, { ...LINE, documentId: "line-2" }, "normal")]);
  assert.deepEqual(results, [{ for: 7, mode: "normal" }, undefined], "two at once");
  await env.line.issue(from_panel());
  assert.deepEqual(await bound(env), NOT_BOUND, "a new line of the panel");
});

test("a line ends with its panel's document, a newer document, its window, the privacy, the setting and the module", async () => {
  const ends: Record<string, (env: ReturnType<typeof make>) => unknown> = {
    "the panel's document left": (env) => env.rows.leave(SURFACE, 5),
    "a newer document took its place": (env) => env.enter(6),
    "the window closed": (env) => env.rows.forget_window(3),
    "no tab of the window": (env) => (env.state.tabs = []),
    "the tab differs in privacy": (env) => (env.state.tabs = [{ ...TAB, incognito: true }]),
    "the surfaces are off": (env) => (env.state.on = false),
    "every row went": (env) => env.rows.clear(),
    "the panel's window changed": (env) => env.enter(5, SURFACE, 4),
  };
  const panel_stays = ["no tab of the window", "the tab differs in privacy"];
  for (const [name, end] of Object.entries(ends)) {
    const env = await opened();
    await end(env);
    assert.equal(await env.line.asker_of(LINE), undefined, name);
    assert.equal(await env.line.is_opener(FRAME), panel_stays.includes(name), name);
    // The same before the line opened.
    const early = make();
    await early.enter(5);
    const ticket = await early.line.issue(from_panel());
    await end(early);
    assert.equal(await early.line.open(ticket, LINE, "normal"), undefined, name);
    early.state.on = true;
    early.state.tabs = [TAB];
    assert.equal(await early.line.open(ticket, LINE, "normal"), undefined, `${name}: the ticket is gone with its try`);
  }
});

test("the module off and on with the panel's document still there revives no line", async () => {
  const env = await opened();
  await env.rows.clear();
  await env.enter(5);
  assert.deepEqual(await bound(env), NOT_BOUND);
});

test("a line of one panel never answers for another, and a panel that went leaves no record behind", async () => {
  const env = make({ tabs: [TAB, { ...TAB, tab_id: 9, window_id: 4, incognito: true }] });
  await env.enter(5);
  await env.enter(6, 43, 4);
  const other = { ...LINE, documentId: "line-2" };
  const [ticket, other_ticket] = [await env.line.issue(from_panel()), await env.line.issue(from_panel(surface_frame_of(43), 4, true))];
  await env.line.open(other_ticket, other, "normal");
  await env.line.open(ticket, LINE, "normal");
  assert.deepEqual([(await env.line.asker_of(LINE))?.incognito, (await env.line.asker_of(other))?.incognito], [false, true]);
  assert.deepEqual([(await env.line.asker_of(LINE))?.tab_id, (await env.line.asker_of(other))?.tab_id], [7, 9]);
  await env.rows.leave(43, 6);
  assert.equal(await env.line.asker_of(other), undefined);
  await env.line.issue(from_panel());
  assert.deepEqual(Object.keys(env.data.get("desertfox_browser_module_surface_lines") as object), ["42"]);
});

const LINES_KEY = "desertfox_browser_module_surface_lines";
const line_ids = ({ data }: ReturnType<typeof make>) => Object.keys((data.get(LINES_KEY) ?? {}) as object);

test("a line's record goes with its window and with the setting, also when its row went first", async () => {
  const closed = make({ tabs: [TAB, { ...TAB, tab_id: 9, window_id: 4 }] });
  await closed.enter(5);
  await closed.enter(6, 43, 4);
  await closed.line.issue(from_panel());
  await closed.line.issue(from_panel(surface_frame_of(43), 4));
  await closed.rows.forget_window(3);
  await closed.line.forget_ended();
  assert.deepEqual(line_ids(closed), ["43"]);
  const last = await opened();
  await last.rows.forget_window(3);
  await last.rows.clear();
  assert.equal(last.data.has(LINES_KEY), false);
});

test("a window or setting that ends while a line opens or asks for its ticket leaves no record", async () => {
  const ends: Record<string, (env: ReturnType<typeof make>) => Promise<void>> = {
    "the window closed": async (env) => {
      await env.rows.forget_window(3);
      await env.line.forget_ended();
    },
    "the setting went off": async (env) => {
      env.state.on = false;
      await env.rows.clear();
    },
  };
  for (const [name, end] of Object.entries(ends)) {
    for (const step of ["issue", "open"] as const) {
      const env = make();
      await env.enter(5);
      const ticket = step === "open" ? await env.line.issue(from_panel()) : undefined;
      const set = env.session.set;
      let ended: Promise<void> | undefined;
      env.session.set = async (items) => {
        if (ended === undefined && LINES_KEY in items) {
          // After the change read that the panel is live, and before it writes. The end itself is not awaited, as it can wait for this change.
          ended = end(env);
          await new Promise((resolve) => setImmediate(resolve));
        }
        return set(items);
      };
      await (step === "open" ? env.line.open(ticket, LINE, "normal") : env.line.issue(from_panel()));
      await ended;
      assert.deepEqual(line_ids(env), [], `${name}, ${step}`);
    }
  }
});

test("a tab's ticket opens no panel's line and a panel's ticket opens no tab's, and neither touches the other's keys", async () => {
  const env = make();
  await env.enter(5);
  const cmdline = create_cmdline_service({
    storage: env.session as never, tickets: env.session as never, new_ticket: () => "tab-ticket", is_other_addon_page: () => false,
    sources: async () => ({ search_engines: [], containers: [] }), container_stores: async () => [], page_config: async () => ({}) as never, key_text: async () => ({}), tab_count: async () => 1, frame_exists: async () => true,
  });
  const tab_ticket = await cmdline.issue_ticket(7);
  const before = JSON.stringify([...env.data].filter(([key]) => key.includes("cmdline")));
  assert.equal(await env.line.open(tab_ticket, LINE, "normal"), undefined);
  const ticket = await env.line.issue(from_panel());
  assert.equal(await cmdline.open(ticket, 7, 0, 3, {}), undefined);
  await env.line.open(ticket, LINE, "normal");
  assert.equal(JSON.stringify([...env.data].filter(([key]) => key.includes("cmdline"))), before);
  assert.equal(await cmdline.is_opener(7, FRAME), false);
  assert.equal(await cmdline.opened_on_addon_page(7, FRAME), false);
});

test("the stored record holds ids only", async () => {
  const env = await opened();
  assert.deepEqual(env.data.get("desertfox_browser_module_surface_lines"), { 42: { document_id: 5, window_id: 3, incognito: false, line_document: "line-1" } });
});
