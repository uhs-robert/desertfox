import assert from "node:assert/strict";
import { test } from "node:test";
import { create_cmdline_panel, create_devtools_cmdline_handlers, create_range_line, NO_VIM_IN_FIND_LINE, NO_VIM_NEEDS_MODULE, PANEL_FRAME_ID, SURFACE_LINE_CONNECT_MS } from "../../src/background/cmdline_panel.ts";
import type { CmdlinePanelDeps, LinePort, PanelTab } from "../../src/background/cmdline_panel.ts";
import { is_other_addon_page, other_addon_origin_of } from "../../src/background/text_origin.ts";
import { CMDLINE_PANEL_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import type { CmdlineOpened } from "../../src/shared/messages/content.ts";
import type { Placement } from "../../src/shared/ui_style_placement.ts";

const ID = "desertfox@test";
const PAGE = "moz-extension://me/cmdline.html";
const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER_KEY = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const PANEL = { id: ID, url: `${PAGE}?panel=${KEY}` };
const LOCKED_TAB: PanelTab = { tab_id: 7, window_id: 2, incognito: false, url: "about:preferences", index: 1 };
type Answer = { ok: true; value?: string } | { ok: false; error: string };
const opened_with = (key: string, typed = ""): Answer => ({ ok: true, value: JSON.stringify({ key, typed }) });

function make(options: { answers?: (Answer | Promise<Answer>)[]; tabs?: PanelTab[]; push_fails?: boolean; place?: Placement; takes_place?: boolean; read_fails?: boolean; keeps_escape?: boolean | Error; holds_keys?: boolean | Error } = {}) {
  const store = new Map<string, unknown>();
  const calls: unknown[] = [];
  // What reached the frame of a surface, in order.
  const pushed: unknown[] = [];
  const lines: unknown[] = [];
  const line_tabs: PanelTab[] = [];
  const tabs = options.tabs ?? [LOCKED_TAB];
  // Each call takes the next answer. A test can hold one back to overlap two opens.
  const answers = options.answers ?? [];
  const deps: CmdlinePanelDeps = {
    session: {
      get: async (key) => (typeof key === "string" && store.has(key) ? { [key]: structuredClone(store.get(key)) } : {}),
      set: async (items) => void Object.entries(items).forEach(([key, value]) => store.set(key, structuredClone(value))),
      remove: async (keys) => void [keys].flat().forEach((key) => store.delete(key)),
    } as CmdlinePanelDeps["session"],
    extension_id: ID,
    page_url: PAGE,
    is_other_addon_page: (address) => is_other_addon_page(address, "moz-extension://me/"),
    addon_origin_of: (address) => other_addon_origin_of(address, "moz-extension://me/"),
    module_keeps_escape: async () => {
      if (options.keeps_escape instanceof Error) throw options.keeps_escape;
      return options.keeps_escape ?? true;
    },
    module_holds_keys: async () => {
      if (options.holds_keys instanceof Error) throw options.holds_keys;
      return options.holds_keys ?? true;
    },
    get_tab: async (tab_id) => tabs.find((tab) => tab.tab_id === tab_id),
    read_place: async () => {
      if (options.read_fails) throw new Error("storage went away");
      return options.place ?? "bottom";
    },
    module_takes_place: async () => options.takes_place ?? true,
    call: async (kind, args) => (calls.push([kind, args]), answers.shift() ?? opened_with(KEY)),
    open_line: async (tab, frame_id, mode) => (line_tabs.push(tab), lines.push([tab.tab_id, frame_id, mode]), { history: ["tab.next"], window_id: tab.window_id, vim_on_escape: true } as unknown as CmdlineOpened),
    push: async (frame_id, id, args) => {
      pushed.push([frame_id, id, args]);
      if (options.push_fails) throw new Error("the page went away");
    },
  };
  return { panel: create_cmdline_panel(deps), store, calls, lines, line_tabs, tabs, pushed };
}

test("open asks the module with the tab id only, then records the panel at its page's address with the keys typed meanwhile", async () => {
  const { panel, store, calls } = make({ answers: [opened_with(KEY, "u\u0007x")] });
  assert.equal(await panel.open(7, "open "), true);
  assert.deepEqual(calls, [["cmdline_panel.open", { tab_id: 7 }]]);
  assert.deepEqual(store.get(CMDLINE_PANEL_STORAGE_KEY), { tab_id: 7, window_id: 2, incognito: false, mode: "normal", text: "open ux", url: PANEL.url, opened: false, place: "bottom" });
  const long = make({ answers: [opened_with(KEY, "y".repeat(500))] });
  await long.panel.open(7, "");
  assert.equal((long.store.get(CMDLINE_PANEL_STORAGE_KEY) as { text: string }).text.length, 64);
});

test("a find line records its mode, and the page that claims it gets the mode and the keys typed meanwhile", async () => {
  const { panel, store, lines } = make({ answers: [opened_with(KEY, "wor")] });
  assert.equal(await panel.open(7, "", "find_backward"), true);
  assert.equal((store.get(CMDLINE_PANEL_STORAGE_KEY) as { mode: string }).mode, "find_backward");
  const opened = await panel.opened({ id: ID, url: PANEL.url });
  assert.deepEqual({ mode: opened?.mode, text: opened?.text }, { mode: "find_backward", text: "wor" });
  assert.deepEqual(lines, [[7, PANEL_FRAME_ID, "find_backward"]]);
});

test("a strip find line asks the module to give the focus back to the strip, and no other line does", async () => {
  const { panel, store, calls } = make({ answers: [opened_with(KEY), opened_with(KEY)] });
  assert.equal(await panel.open(7, "", "strip_find"), true);
  assert.equal((store.get(CMDLINE_PANEL_STORAGE_KEY) as { mode: string }).mode, "strip_find");
  assert.equal(await panel.open(7, "", "find_forward"), true);
  assert.deepEqual(calls, [["cmdline_panel.open", { tab_id: 7, strip: 1 }], ["cmdline_panel.open", { tab_id: 7 }]]);
});

test("a plain line of the strip asks for the focus back too, and keeps its normal mode", async () => {
  const { panel, store, calls } = make({ answers: [opened_with(KEY)] });
  assert.equal(await panel.open(7, "tab.act --workspace ", "normal", false, true), true);
  const { mode, text } = store.get(CMDLINE_PANEL_STORAGE_KEY) as { mode: string; text: string };
  assert.deepEqual([calls, mode, text], [[["cmdline_panel.open", { tab_id: 7, strip: 1 }]], "normal", "tab.act --workspace "]);
});

test("the line of a range row opens with the command typed in, and a panel that refuses or breaks gives one notice on the tab", async () => {
  for (const [why, open] of [["opened", async () => true], ["refused", async () => false], ["broke", async () => Promise.reject(new Error("no module"))]] as [string, () => Promise<boolean>][]) {
    const calls: unknown[] = [];
    const line = create_range_line({ text_of: async ({ id }) => `${id} `, open: (tab_id, text) => (calls.push(["open", tab_id, text]), open()), refuse: async (tab_id, id, message) => void calls.push(["refuse", tab_id, id, message]) });
    await line(7, { id: "tab.act", prompt: { param: "workspace" } });
    assert.deepEqual(calls, [["open", 7, "tab.act "], ...(why === "opened" ? [] : [["refuse", 7, "tab.act", "The command line did not open"]])], why);
  }
});

test("a refusal, a module with no handler or a bad answer records nothing and keeps the record before it, so the caller falls back to the address bar", async () => {
  const { panel, store } = make({ answers: [opened_with(KEY), { ok: false, error: "The command line is already open" }, { ok: true }, opened_with("../popup.html"), { ok: true, value: "not json" }] });
  await panel.open(7, "first");
  const before = store.get(CMDLINE_PANEL_STORAGE_KEY);
  for (let attempt = 0; attempt < 4; attempt++) assert.equal(await panel.open(7, ""), false, String(attempt));
  assert.deepEqual(store.get(CMDLINE_PANEL_STORAGE_KEY), before);
  assert.equal(await make().panel.open(99, ""), false, "a tab that is gone");
});

test("overlapping opens wait their turn, so a failed one never removes the newer record", async () => {
  let answer_first: (answer: Answer) => void = () => undefined;
  const { panel, store, calls } = make({ answers: [new Promise<Answer>((resolve) => (answer_first = resolve)), opened_with(OTHER_KEY)] });
  const older = panel.open(7, "older");
  const newer = panel.open(7, "newer");
  const page = panel.opened({ id: ID, url: `${PAGE}?panel=${OTHER_KEY}` });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1, "the second open asked the module while the first waited");
  answer_first({ ok: false, error: "The tab that asked is no longer selected" });
  assert.equal(await older, false);
  assert.equal(await newer, true);
  assert.equal((store.get(CMDLINE_PANEL_STORAGE_KEY) as { text: string }).text, "newer");
  assert.ok(await page, "the newer panel's page, which asked while the opens were under way, gets its line");
});

test("only the extension's own cmdline.html with no tab, at the panel's address, gets the panel line, once", async () => {
  const { panel, lines } = make();
  assert.equal(await panel.opened(PANEL), undefined, "no record yet");
  await panel.open(7, "tab.move ");
  const refused = [
    { ...PANEL, tab: { id: 7, windowId: 2 } },
    { ...PANEL, url: PAGE },
    { ...PANEL, url: `${PAGE}?panel=${OTHER_KEY}` },
    { ...PANEL, url: "moz-extension://me/popup.html" },
    { ...PANEL, id: "other@test" },
  ];
  for (const sender of refused) assert.equal(await panel.opened(sender), undefined, JSON.stringify(sender));
  const opened = await panel.opened(PANEL);
  assert.equal(opened?.text, "tab.move ");
  assert.equal(opened?.mode, "normal");
  assert.deepEqual(opened?.history, ["tab.next"]);
  assert.deepEqual(lines, [[7, PANEL_FRAME_ID, "normal"]]);
  assert.equal(await panel.opened(PANEL), undefined, "a second page at the same address");
});

test("two pages at once: only one takes the panel", async () => {
  const { panel } = make();
  await panel.open(7, "");
  const answers = await Promise.all([panel.opened(PANEL), panel.opened(PANEL)]);
  assert.equal(answers.filter((answer) => answer !== undefined).length, 1);
});

test("a tab that moved to another window or closed gets no line", async () => {
  const { panel, tabs } = make();
  await panel.open(7, "");
  tabs[0] = { ...LOCKED_TAB, window_id: 5 };
  assert.equal(await panel.opened(PANEL), undefined);
});

test("asker_of: a frame of a tab as before, the opened panel for its tab, and nobody else", async () => {
  const { panel } = make({ tabs: [{ ...LOCKED_TAB, incognito: true }] });
  assert.deepEqual(await panel.asker_of({ id: ID, url: "https://example.com/", frameId: 2, tab: { id: 4, windowId: 1, incognito: false } }), { tab_id: 4, frame_id: 2, window_id: 1, incognito: false });
  assert.equal(await panel.asker_of({ tab: { id: 4, windowId: 1 } }), undefined, "a tab sender with no frame");
  assert.equal(await panel.asker_of(PANEL), undefined, "no record");
  await panel.open(7, "");
  assert.equal(await panel.asker_of(PANEL), undefined, "recorded but not opened yet");
  await panel.opened(PANEL);
  assert.deepEqual(await panel.asker_of(PANEL), { tab_id: 7, frame_id: PANEL_FRAME_ID, window_id: 2, incognito: true });
  // Another copy of the page with no tab, in another extension's frame or a sidebar, has no key or another one.
  for (const url of [PAGE, `${PAGE}?panel=${OTHER_KEY}`, "moz-extension://me/popup.html"]) assert.equal(await panel.asker_of({ id: ID, url }), undefined, url);
});

test("the record goes when the line ends, its tab closes or loads, another tab of its window comes up or another window takes the focus", async () => {
  const ends: [string, (panel: ReturnType<typeof make>["panel"]) => Promise<void>][] = [
    ["Enter or Escape", (panel) => panel.closed(PANEL)],
    ["its tab closed or loaded", (panel) => panel.forget(7)],
    ["a tab switch in its window", (panel) => panel.left(2)],
    ["another window took the focus", (panel) => panel.focused(3)],
    ["the focus left Firefox", (panel) => panel.focused(-1)],
  ];
  for (const [what, end] of ends) {
    const { panel, store } = make();
    await panel.open(7, "");
    await panel.opened(PANEL);
    await end(panel);
    assert.equal(store.has(CMDLINE_PANEL_STORAGE_KEY), false, what);
    assert.equal(await panel.asker_of(PANEL), undefined, what);
  }
  const stays: [string, (panel: ReturnType<typeof make>["panel"]) => Promise<void>][] = [
    ["another page closed", (panel) => panel.closed({ id: ID, url: `${PAGE}?panel=${OTHER_KEY}` })],
    ["another tab closed", (panel) => panel.forget(8)],
    ["a tab switch in another window", (panel) => panel.left(3)],
    ["its own window took the focus", (panel) => panel.focused(2)],
  ];
  for (const [what, end] of stays) {
    const { panel } = make();
    await panel.open(7, "");
    await panel.opened(PANEL);
    await end(panel);
    assert.ok(await panel.asker_of(PANEL), what);
  }
});

test("the DevTools ask opens the line over the tab it names, refuses with a notice when the line does not open, and refuses when the module could not name a tab", async () => {
  const opened: number[] = [];
  const refusals: [number | undefined, string][] = [];
  let line_opens = true;
  const handlers = create_devtools_cmdline_handlers({
    open: async (tab_id) => (opened.push(tab_id), line_opens),
    refuse: async (tab_id, message) => void refusals.push([tab_id, message]),
  });
  const ask = handlers["devtools_cmdline.ask"];
  await ask({ tab_id: 4 });
  assert.deepEqual(opened, [4]);
  assert.deepEqual(refusals, []);
  line_opens = false;
  await ask({ tab_id: 5 });
  assert.deepEqual(refusals, [[5, "The command line did not open over DevTools"]]);
  await ask({});
  assert.deepEqual(opened, [4, 5], "no tab, no panel");
  assert.deepEqual(refusals.at(-1), [undefined, "The command line cannot tell which tab this DevTools inspects, so it does not open here"]);
  await ask({ tab_id: 1.5 });
  assert.deepEqual(opened, [4, 5]);
});

test("a panel asked for over another add-on's page stays that page's line after its tab shows a web page", async () => {
  const addon: PanelTab = { ...LOCKED_TAB, url: "moz-extension://vault/list.html" };
  const { panel, tabs } = make({ tabs: [addon] });
  await panel.open(7, "open https://example.org/entry");
  tabs[0] = { ...addon, url: "https://example.org/" };
  await panel.opened(PANEL);
  assert.equal((await panel.asker_of(PANEL))?.from_addon, true);
  const other = make({ tabs: [{ ...LOCKED_TAB, url: "moz-extension://me/help.html" }] });
  await other.panel.open(7, "");
  await other.panel.opened(PANEL);
  assert.equal((await other.panel.asker_of(PANEL))?.from_addon, undefined, "DesertFox's own page is no other add-on's");
});

// ---- A line for the keys of another add-on's panel (a surface), drawn over the page.
const SURFACE_FRAME = -44;
const LINE_ID = "6f1c2a8e-0d4b-4f7e-9a51-3c2b1d0e9f87";

function fake_port(sender: LinePort["sender"]) {
  const ends: (() => void)[] = [];
  const port = { sender, disconnected: false, disconnect: () => void (port.disconnected = true), onDisconnect: { addListener: (listener: () => void) => void ends.push(listener) } };
  return { port, end: () => ends.forEach((listener) => listener()) };
}
const turns = () => new Promise((resolve) => setImmediate(resolve));

// The relay of the surface's `cmdline.open`, then the page that claims the panel and holds its port.
async function surface_line(made: ReturnType<typeof make>, args: Record<string, unknown> = {}) {
  const answer = made.panel.open_for_surface(7, SURFACE_FRAME, { remote_id: LINE_ID, ...args });
  await turns();
  const opened = await made.panel.opened(PANEL);
  const { port, end } = fake_port(PANEL);
  made.panel.connect_line(port);
  return { answer: await answer, opened, port, end };
}

test("a surface's line opens over its tab as a strip line does, from another add-on, and answers once its page holds the port", async () => {
  const made = make();
  const { answer, opened, port } = await surface_line(made, { text: "set\u0007 ", search: "backward" });
  assert.deepEqual(answer, { ok: true });
  assert.deepEqual(made.calls, [["cmdline_panel.open", { tab_id: 7, strip: 1 }]], "the focus goes back to the panel, as to a strip item");
  assert.deepEqual(made.store.get(CMDLINE_PANEL_STORAGE_KEY), { tab_id: 7, window_id: 2, incognito: false, mode: "find_backward", text: "set ", url: PANEL.url, opened: true, place: "bottom", from_addon: true, surface_line: { frame: SURFACE_FRAME, line: LINE_ID } });
  assert.equal(opened?.surface, true);
  assert.equal(port.disconnected, false);
  assert.equal((await made.panel.asker_of(PANEL))?.from_addon, true, "its line keeps no history");
  const plain = make();
  await plain.panel.open(7, "");
  assert.equal((await plain.panel.opened(PANEL))?.surface, undefined, "a line of a tab is no surface's");
});

test("a surface's line that the module refuses, that never connects or has no line id fails, so the surface lets its keys go", async (t) => {
  const refused = make({ answers: [{ ok: false, error: "The command line is already open" }] });
  assert.deepEqual(await refused.panel.open_for_surface(7, SURFACE_FRAME, { remote_id: LINE_ID }), { ok: false, message: "The command line did not open" });
  for (const remote_id of [undefined, 5, "x".repeat(65)]) {
    const bad = make();
    assert.equal((await bad.panel.open_for_surface(7, SURFACE_FRAME, { remote_id })).ok, false, String(remote_id));
    assert.deepEqual(bad.calls, [], "the module is not asked");
  }
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const silent = make();
  let settled: unknown;
  void silent.panel.open_for_surface(7, SURFACE_FRAME, { remote_id: LINE_ID }).then((answer) => (settled = answer));
  await turns();
  t.mock.timers.tick(SURFACE_LINE_CONNECT_MS - 1);
  await turns();
  assert.equal(settled, undefined, "it waits for the page");
  t.mock.timers.tick(1);
  await turns();
  assert.deepEqual(settled, { ok: false, message: "The command line did not open" });
  await silent.panel.opened(PANEL);
  const { port } = fake_port(PANEL);
  silent.panel.connect_line(port);
  await turns();
  assert.equal(port.disconnected, true, "a page that connects after the surface gave up is cut, so its line closes");
});

test("the end of the line's port tells the surface, with the line's id, also after Enter or Escape removed the record, and a gone surface throws nothing", async () => {
  for (const push_fails of [false, true]) {
    const made = make({ push_fails });
    const { end } = await surface_line(made);
    await made.panel.closed(PANEL);
    end();
    await turns();
    assert.deepEqual(made.pushed, [[SURFACE_FRAME, "cmdline.end", { remote_id: LINE_ID }]], String(push_fails));
  }
});

test("a port of any other page, or of a line that is no surface's, is cut and tells nobody", async () => {
  const made = make();
  await made.panel.open(7, "");
  await made.panel.opened(PANEL);
  for (const sender of [PANEL, { ...PANEL, url: `${PAGE}?panel=${OTHER_KEY}` }, { ...PANEL, tab: { id: 7, windowId: 2 } }, undefined]) {
    const { port, end } = fake_port(sender);
    made.panel.connect_line(port);
    await turns();
    end();
    await turns();
    assert.equal(port.disconnected, true, JSON.stringify(sender));
  }
  assert.deepEqual(made.pushed, []);
  const other = make();
  const answer = other.panel.open_for_surface(7, SURFACE_FRAME, { remote_id: LINE_ID });
  await turns();
  const { port } = fake_port(PANEL);
  other.panel.connect_line(port);
  await turns();
  assert.equal(port.disconnected, true, "a page that never claimed the line");
  void answer;
});

test("the find steps of a surface line's page reach the surface for its line, cleaned, and nothing else passes", async () => {
  const made = make();
  await surface_line(made, { search: "forward" });
  assert.equal(await made.panel.line_step(PANEL, "cmdline.find_text", { text: "pass\u0000word" }), true);
  assert.equal(await made.panel.line_step(PANEL, "cmdline.find_end", { keep: true }), true);
  assert.equal(await made.panel.line_step(PANEL, "cmdline.find_text", {}), true);
  for (const [sender, id] of [[PANEL, "cmdline.open"], [PANEL, "cmdline.end"], [PANEL, "ui.toast"], [{ ...PANEL, url: PAGE }, "cmdline.find_text"], [{ ...PANEL, tab: { id: 7, windowId: 2 } }, "cmdline.find_text"]] as const) {
    assert.equal(await made.panel.line_step(sender, id, { text: "x" }), false, `${JSON.stringify(sender)} ${id}`);
  }
  assert.deepEqual(made.pushed, [
    [SURFACE_FRAME, "cmdline.find_text", { remote_id: LINE_ID, text: "password" }],
    [SURFACE_FRAME, "cmdline.find_end", { remote_id: LINE_ID, keep: true }],
    [SURFACE_FRAME, "cmdline.find_text", { remote_id: LINE_ID, text: "" }],
  ]);
  const plain = make();
  await plain.panel.open(7, "", "find_forward");
  await plain.panel.opened(PANEL);
  assert.equal(await plain.panel.line_step(PANEL, "cmdline.find_text", { text: "x" }), false, "the find line of a locked tab");
});

test("the typed text of a surface's `:` line never reaches the panel as a find step", async () => {
  const made = make();
  await surface_line(made);
  assert.equal(await made.panel.line_step(PANEL, "cmdline.find_text", { text: "x" }), false);
  assert.equal(await made.panel.line_step(PANEL, "cmdline.find_end", { keep: true }), false);
  assert.deepEqual(made.pushed, []);
});

test("the line of a locked page opens with the store id of its tab, which marks the current container", async () => {
  const { panel, line_tabs } = make({ tabs: [{ ...LOCKED_TAB, cookieStoreId: "firefox-container-2" }] });
  assert.equal(await panel.open(7, ""), true);
  await panel.opened({ id: ID, url: PANEL.url });
  assert.equal(line_tabs[0]?.cookieStoreId, "firefox-container-2");
});

test("a line asks the module for the place the style gives it, and the page claiming the record hears the same place", async () => {
  for (const place of ["top", "center"] as const) {
    const { panel, calls } = make({ place });
    assert.equal(await panel.open(7, ""), true);
    assert.deepEqual(calls, [["cmdline_panel.open", { tab_id: 7, place }]], place);
    assert.equal((await panel.opened({ id: ID, url: PANEL.url }))?.place, place);
  }
  const bottom = make({ place: "bottom" });
  await bottom.panel.open(7, "");
  assert.deepEqual(bottom.calls, [["cmdline_panel.open", { tab_id: 7 }]], "the bottom is the module's default, so no arg");
  const strip = make({ place: "center" });
  await strip.panel.open(7, "", "normal", false, true);
  assert.deepEqual(strip.calls, [["cmdline_panel.open", { tab_id: 7, strip: 1, place: "center" }]]);
});

test("a find line, the strip find line included, stays at the bottom whatever the place", async () => {
  for (const mode of ["find_forward", "find_backward", "strip_find"]) {
    const { panel, calls } = make({ place: "center" });
    await panel.open(7, "", mode);
    assert.deepEqual(calls.map((call) => (call as [string, { place?: string }])[1].place), [undefined], mode);
    assert.equal((await panel.opened({ id: ID, url: PANEL.url }))?.place, "bottom", mode);
  }
});

test("a module older than level 20 gets no place arg, and its line is recorded at the bottom", async () => {
  const { panel, calls } = make({ place: "center", takes_place: false });
  assert.equal(await panel.open(7, ""), true);
  assert.deepEqual(calls, [["cmdline_panel.open", { tab_id: 7 }]]);
  assert.equal((await panel.opened({ id: ID, url: PANEL.url }))?.place, "bottom", "the page draws for the bottom the module used");
});

test("a failed read of the place opens the line at the bottom", async () => {
  const { panel, calls } = make({ place: "top", read_fails: true });
  assert.equal(await panel.open(7, ""), true);
  assert.deepEqual(calls, [["cmdline_panel.open", { tab_id: 7 }]]);
});

test("vim mode in the panel needs a module that keeps Escape from closing it, and a module that cannot say so is an older module", async () => {
  for (const [why, keeps_escape, no_vim] of [["says it", true, undefined], ["does not say it", false, NO_VIM_NEEDS_MODULE], ["has no hello", new Error("no hello"), NO_VIM_NEEDS_MODULE]] as const) {
    const { panel } = make({ answers: [opened_with(KEY)], keeps_escape });
    await panel.open(7, "");
    const opened = await panel.opened(PANEL);
    assert.equal(opened?.no_vim, no_vim, why);
    assert.equal(opened?.vim_on_escape, no_vim === undefined, `${why}: the setting reaches the page only where vim mode can start`);
  }
});

test("a find line of the strip, or of another add-on's panel, keeps Escape as its end, and a plain search line or a surface's colon line does not", async () => {
  const asked = async (mode: string, surface?: boolean) => {
    const { panel } = make({ answers: [opened_with(KEY)] });
    if (surface) {
      const opening = panel.open_for_surface(7, -3, { remote_id: "l1", ...(mode === "normal" ? {} : { search: mode === "find_forward" ? "forward" : "backward" }) });
      await new Promise((resolve) => setImmediate(resolve));
      const opened = await panel.opened(PANEL);
      panel.connect_line({ sender: PANEL, disconnect: () => undefined, onDisconnect: { addListener: () => undefined } });
      await opening;
      return opened;
    }
    await panel.open(7, "", mode);
    return panel.opened(PANEL);
  };
  assert.equal((await asked("strip_find"))?.no_vim, NO_VIM_IN_FIND_LINE);
  assert.equal((await asked("find_forward", true))?.no_vim, NO_VIM_IN_FIND_LINE);
  assert.equal((await asked("find_backward", true))?.vim_on_escape, false);
  assert.equal((await asked("find_forward"))?.no_vim, undefined);
  assert.equal((await asked("normal", true))?.no_vim, undefined);
  assert.equal((await asked("normal"))?.vim_on_escape, true);
});

test("the panel's record keeps the origin of the add-on whose page it opened over, and its asker names it", async () => {
  const vault: PanelTab = { tab_id: 8, window_id: 2, incognito: true, url: "moz-extension://vault/list.html#/item", index: 2 };
  const { panel, store } = make({ answers: [opened_with(KEY), opened_with(KEY)], tabs: [LOCKED_TAB, vault] });
  await panel.open(8, "");
  assert.equal((store.get(CMDLINE_PANEL_STORAGE_KEY) as { addon?: string }).addon, "moz-extension://vault");
  await panel.opened(PANEL);
  assert.deepEqual(await panel.asker_of(PANEL), { tab_id: 8, frame_id: PANEL_FRAME_ID, window_id: 2, incognito: true, from_addon: true, addon: "moz-extension://vault" });
  await panel.open(7, "");
  assert.equal("addon" in (store.get(CMDLINE_PANEL_STORAGE_KEY) as object), false, "a locked page of the browser has no add-on");
  await panel.opened(PANEL);
  assert.deepEqual(await panel.asker_of(PANEL), { tab_id: 7, frame_id: PANEL_FRAME_ID, window_id: 2, incognito: false });
});

test("a line over a tab that shows an add-on's page records that add-on, and a surface line records the one its page code named or none, not the context tab's", async () => {
  const other: PanelTab = { ...LOCKED_TAB, url: "moz-extension://other/page.html" };
  const none = make({ answers: [opened_with(KEY)], tabs: [other] });
  await none.panel.open(7, "", "normal", true);
  assert.equal((none.store.get(CMDLINE_PANEL_STORAGE_KEY) as { addon?: string }).addon, "moz-extension://other", "the router says the text is an add-on's and the tab shows it");
  const unnamed = make({ answers: [opened_with(KEY)], tabs: [other] });
  const unnamed_opening = unnamed.panel.open_for_surface(7, -3, { remote_id: "l2" });
  await new Promise((resolve) => setImmediate(resolve));
  await unnamed.panel.opened(PANEL);
  unnamed.panel.connect_line({ sender: PANEL, disconnect: () => undefined, onDisconnect: { addListener: () => undefined } });
  await unnamed_opening;
  assert.equal("addon" in (unnamed.store.get(CMDLINE_PANEL_STORAGE_KEY) as object), false, "a surface that names none leaves none, not the context tab's add-on");
  const { panel, store } = make({ answers: [opened_with(KEY)], tabs: [other] });
  const opening = panel.open_for_surface(7, -3, { remote_id: "l1" }, "moz-extension://vault");
  await new Promise((resolve) => setImmediate(resolve));
  await panel.opened(PANEL);
  panel.connect_line({ sender: PANEL, disconnect: () => undefined, onDisconnect: { addListener: () => undefined } });
  await opening;
  assert.deepEqual(await panel.asker_of(PANEL), { tab_id: 7, frame_id: PANEL_FRAME_ID, window_id: 2, incognito: false, from_addon: true, addon: "moz-extension://vault" });
  assert.equal((store.get(CMDLINE_PANEL_STORAGE_KEY) as { addon?: string }).addon, "moz-extension://vault");
});

test("the panel's page gets the held keys of its own panel, asked for by that panel's key, and no other page gets any", async () => {
  const { panel, calls } = make({ answers: [opened_with(KEY), { ok: true, value: "a <Enter> <C-w>" }, { ok: true, value: "" }] });
  await panel.open(7, "");
  assert.deepEqual(await panel.take_keys(PANEL), [], "before the page took its line");
  assert.equal((await panel.opened(PANEL))?.holds_keys, true);
  for (const other of [{ id: ID, url: `${PAGE}?panel=${OTHER_KEY}` }, { ...PANEL, id: "other@addon" }, { ...PANEL, tab: { id: 7, windowId: 2 } }]) assert.deepEqual(await panel.take_keys(other), []);
  assert.equal(calls.length, 1, "a page that is not the panel's reached the module");
  assert.deepEqual(await panel.take_keys(PANEL), ["a", "<Enter>", "<C-w>"]);
  assert.deepEqual(calls[1], ["cmdline_panel.take_keys", { panel: KEY }]);
  assert.deepEqual(await panel.take_keys(PANEL), [], "the module gives the keys once");
});

test("a refusal, a bad token or too many tokens give the line no held keys", async () => {
  const bad: Answer[] = [{ ok: false, error: "That command line is not open" }, { ok: true }, { ok: true, value: "a  b" }, { ok: true, value: "a \u0007" }, { ok: true, value: Array(65).fill("a").join(" ") }];
  for (const answer of bad) {
    const { panel } = make({ answers: [opened_with(KEY), answer] });
    await panel.open(7, "");
    await panel.opened(PANEL);
    assert.deepEqual(await panel.take_keys(PANEL), [], JSON.stringify(answer).slice(0, 60));
  }
});

test("the page is told to ask for held keys only with a module that holds them", async () => {
  for (const holds_keys of [false, new Error("no hello")]) {
    const { panel } = make({ answers: [opened_with(KEY, "ab")], holds_keys });
    await panel.open(7, "");
    const opened = await panel.opened(PANEL);
    assert.equal(opened?.holds_keys, undefined);
    assert.equal(opened?.text, "ab", "an older module's text still starts the line");
  }
});
