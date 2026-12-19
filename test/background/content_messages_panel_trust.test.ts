// The command line panel's page is web-accessible, so `is_extension_page` refuses it. Its run keeps the trust of a line the user typed through the panel's record alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_cmdline_panel } from "../../src/background/cmdline_panel.ts";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";
import { is_extension_page } from "../../src/background/extension_page.ts";

const ID = "test@desertfox";
const ORIGIN = "moz-extension://abc/";
const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const PANEL_TAB = 4;
Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => ORIGIN + path } } });

type Sender = browser.runtime.MessageSender;
const panel_page: Sender = { id: ID, url: `${ORIGIN}cmdline.html?panel=${KEY}` };

function make(is_opener = false) {
  const requests: Record<string, unknown>[] = [];
  const store = new Map<string, unknown>();
  const panel = create_cmdline_panel({
    session: {
      get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
      set: async (items: object) => void Object.entries(items).forEach(([key, value]) => store.set(key, value)),
      remove: async (key: string) => void store.delete(key),
    } as never,
    extension_id: ID,
    page_url: `${ORIGIN}cmdline.html`,
    is_other_addon_page: () => false,
    addon_origin_of: () => undefined,
    module_keeps_escape: async () => true,
    module_holds_keys: async () => true,
    get_tab: async () => ({ tab_id: PANEL_TAB, window_id: 1, incognito: false, url: "about:preferences" }),
    read_place: async () => "bottom",
    module_takes_place: async () => false,
    call: async () => ({ ok: true, value: JSON.stringify({ key: KEY, typed: "" }) }),
    open_line: async () => ({}) as never,
    push: async () => undefined,
  });
  const deps = {
    is_own_page: (sender: Sender) => is_extension_page(sender, ID, ORIGIN),
    get_config: () => Promise.resolve({ search_engines: {}, settings: {} }),
    media_discovery: { key_ran: async () => {} },
    macro_replay: { wait_unless_from: async () => {} },
    cmdline: { target_of: async () => undefined, opened_on_addon_page: async () => false, is_opener: async () => is_opener },
    cmdline_panel: panel,
    router: { run: async (request: Record<string, unknown>) => (requests.push(request), { ok: true }) },
    router_deps: {},
  } as unknown as ContentDeps;
  return {
    panel,
    run: async (sender: Sender, extra: Record<string, unknown> = {}) => {
      await content_handlers(deps).run.run({ type: "run", mode: "normal", invocations: [{ id: "open.url", args: {} }], from_line: true, ...extra } as never, sender);
      return requests.at(-1)!;
    },
  };
}

test("a run of the recorded panel comes from no page, from the panel and from its tab", async () => {
  const { panel, run } = make();
  await panel.open(PANEL_TAB, "");
  await panel.opened(panel_page);
  const request = await run(panel_page);
  assert.equal("from_page" in request, false);
  assert.equal(request["from_panel"], true);
  assert.equal(request["sender_tab_id"], PANEL_TAB);
});

test("a run of any other copy of the page comes from a page and from no panel, while the panel is open", async () => {
  const others: Record<string, Sender> = {
    "no tab, no key": { id: ID, url: `${ORIGIN}cmdline.html` },
    "no tab, another key": { id: ID, url: `${ORIGIN}cmdline.html?panel=1${KEY.slice(1)}` },
    "no tab, frame id 0": { id: ID, url: `${ORIGIN}cmdline.html`, frameId: 0 },
    "the panel's address in a tab": { ...panel_page, frameId: 0, tab: { id: 9, windowId: 1, url: panel_page.url } as browser.tabs.Tab },
    "the panel's address under another id": { ...panel_page, id: "other@ext" },
  };
  for (const [name, sender] of Object.entries(others)) {
    const { panel, run } = make();
    await panel.open(PANEL_TAB, "");
    await panel.opened(panel_page);
    const request = await run(sender);
    assert.equal(request["from_page"], true, name);
    assert.equal("from_panel" in request, false, name);
  }
});

test("the panel's address without a claimed record comes from a page", async () => {
  const unclaimed = make();
  await unclaimed.panel.open(PANEL_TAB, "");
  assert.equal((await unclaimed.run(panel_page))["from_page"], true);
  const ended = make();
  await ended.panel.open(PANEL_TAB, "");
  await ended.panel.opened(panel_page);
  await ended.run(panel_page);
  const second = await ended.run(panel_page);
  assert.equal(second["from_page"], true, "the first run ends the record");
  assert.equal("from_panel" in second, false);
});

// A surface is another add-on's panel: its frame id is negative and its sender tab is only the tab its window shows.
test("a surface relays only the line over the page, which goes to the panel record with its context tab, and nothing of it reaches a frame of that tab", async () => {
  const asked: unknown[] = [];
  const sent: unknown[] = [];
  Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => ORIGIN + path }, tabs: { sendMessage: async (...args: unknown[]) => void sent.push(args) } } });
  const cmdline_panel = {
    open_for_surface: async (...args: unknown[]) => (asked.push(["open", ...args]), { ok: true }),
    line_step: async (...args: unknown[]) => (asked.push(["step", ...args]), true),
  };
  const relay = content_handlers({ cmdline_panel } as unknown as ContentDeps).relay.run;
  const surface: Sender = { frameId: -44, url: "moz-extension://vault/", tab: { id: PANEL_TAB, windowId: 1 } as browser.tabs.Tab, surface_kind: "sidebar" } as Sender;
  const open = { type: "relay", to: "top", id: "cmdline.open", args: { remote_id: "line", search: "forward" } } as const;
  assert.deepEqual(await relay(open as never, surface), { ok: true });
  assert.deepEqual(asked, [["open", PANEL_TAB, -44, { remote_id: "line", search: "forward" }, "moz-extension://vault"]], "the add-on's origin comes from the surface's address");
  for (const id of ["cmdline.token", "cmdline.find_status", "ui.toast", "whichkey.draw", "cmdline.end"]) assert.equal(await relay({ ...open, id } as never, surface), undefined, id);
  assert.equal(await relay(open as never, { ...surface, tab: undefined }), undefined, "no context tab");
  assert.deepEqual(sent, []);
  assert.equal(asked.length, 1);
  assert.deepEqual(await relay({ ...open, id: "cmdline.find_text", args: { text: "a" } } as never, panel_page), { ok: true }, "the line's page sends a step");
  assert.deepEqual(asked.at(-1), ["step", panel_page, "cmdline.find_text", { text: "a" }]);
  Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => ORIGIN + path } } });
});

test("a popup's relay opens only a search line, whatever its page code sends, and a panel's opens the line it asks for", async () => {
  const asked: unknown[] = [];
  Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => ORIGIN + path }, tabs: { sendMessage: async () => assert.fail("nothing reaches a frame of the tab") } } });
  const cmdline_panel = { open_for_surface: async (...args: unknown[]) => (asked.push(args[2]), { ok: true }) };
  const relay = content_handlers({ cmdline_panel } as unknown as ContentDeps).relay.run;
  const surface_of = (surface_kind?: string) => ({ frameId: -44, url: "moz-extension://vault/", tab: { id: PANEL_TAB, windowId: 1 }, ...(surface_kind && { surface_kind }) }) as unknown as Sender;
  const open = (args: Record<string, unknown>) => ({ type: "relay", to: "top", id: "cmdline.open", args: { remote_id: "line", ...args } }) as never;
  for (const search of ["forward", "backward"]) assert.deepEqual(await relay(open({ search }), surface_of("popup")), { ok: true }, search);
  for (const args of [{}, { text: "set " }, { search: "sideways" }, { mode: "search" }]) {
    for (const kind of ["popup", undefined]) assert.equal(await relay(open(args), surface_of(kind)), undefined, `${JSON.stringify(args)} from ${kind}`);
  }
  assert.deepEqual(await relay(open({}), surface_of("sidebar")), { ok: true }, "a panel's bare :");
  assert.deepEqual(asked.map((args) => (args as { search?: string }).search), ["forward", "backward", undefined]);
  Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => ORIGIN + path } } });
});

test("a tab verb of list mode keeps the panel's record, so the next verb still comes from the open line, and Enter forgets it", async () => {
  const { panel, run } = make(true);
  await panel.open(PANEL_TAB, "");
  await panel.opened(panel_page);
  for (let verb = 0; verb < 2; verb++) {
    const request = await run(panel_page, { skip_repeat: true });
    assert.equal(request["from_open_line"], true, `verb ${verb + 1}`);
    assert.equal(request["from_panel"], true, `verb ${verb + 1}`);
    assert.equal("frame_id" in request, false, "the panel's run keeps its own frame, not the tab's top frame");
  }
  await run(panel_page);
  assert.equal(await panel.asker_of(panel_page), undefined);
});
