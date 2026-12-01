// The command line panel's page is web-accessible, so `is_extension_page` refuses it. Its run keeps the trust of a line the user typed through the panel's record alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_cmdline_panel } from "../../src/background/cmdline_panel.ts";
import { create_surface_line } from "../../src/background/surface_line.ts";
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

function make() {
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
    get_tab: async () => ({ tab_id: PANEL_TAB, window_id: 1, incognito: false, url: "about:preferences" }),
    call: async () => ({ ok: true, value: JSON.stringify({ key: KEY, typed: "" }) }),
    open_line: async () => ({}) as never,
  });
  const live = { document_id: 5, window_id: 1 };
  const surface_line = create_surface_line({
    session: {
      get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
      set: async (items: object) => void Object.entries(items).forEach(([key, value]) => store.set(key, value)),
    } as never,
    extension_id: ID,
    page_url: `${ORIGIN}cmdline.html`,
    new_ticket: () => "ticket",
    live_surface: async (surface) => (surface === 42 ? live : undefined),
    active_tab: async () => ({ tab_id: PANEL_TAB, window_id: 1, incognito: false, url: "https://example.org/" }),
    line_data: async () => ({}) as never,
  });
  const deps = {
    is_own_page: (sender: Sender) => is_extension_page(sender, ID, ORIGIN),
    get_config: () => Promise.resolve({ search_engines: {}, settings: {} }),
    media_discovery: { key_ran: async () => {} },
    macro_replay: { wait_unless_from: async () => {} },
    cmdline: { target_of: async () => undefined, opened_on_addon_page: async () => false },
    cmdline_panel: panel,
    surface_line,
    router: { run: async (request: Record<string, unknown>) => (requests.push(request), { ok: true }) },
    router_deps: {},
    tab_visual: { note_run: () => 1, answered: () => {} },
  } as unknown as ContentDeps;
  return {
    panel,
    surface_line,
    requests,
    answer: (sender: Sender, from_line = true) => content_handlers(deps).run.run({ type: "run", mode: "normal", invocations: [{ id: "open.url", args: {} }], ...(from_line && { from_line: true }) } as never, sender),
    run: async (sender: Sender) => {
      await content_handlers(deps).run.run({ type: "run", mode: "normal", invocations: [{ id: "open.url", args: {} }], from_line: true } as never, sender);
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

test("a run from the frame of a line in another add-on's panel is refused: it has no trust of the module's panel and runs nothing", async () => {
  const line_frame = { id: ID, url: `${ORIGIN}cmdline.html`, documentId: "line-1" } as Sender;
  const env = make();
  const ticket = await env.surface_line.issue({ frameId: -44, tab: { id: PANEL_TAB, windowId: 1, incognito: false } });
  await env.surface_line.open(ticket, line_frame, "normal");
  assert.equal((await env.surface_line.asker_of(line_frame))?.tab_id, PANEL_TAB, "it is a line the other handlers answer");
  for (const from_line of [true, false]) assert.equal(((await env.answer(line_frame, from_line)) as { ok: boolean }).ok, false);
  assert.deepEqual(env.requests, []);
});

test("a run that the page code around such a line sends comes from a page, with the typed text marked", async () => {
  const env = make();
  await env.answer({ frameId: -44, url: "moz-extension://vault/", tab: { id: PANEL_TAB, windowId: 1, incognito: false, url: "https://example.org/" } } as Sender);
  const { from_page, from_line, from_addon, skip_repeat, frame_id, window_id } = env.requests[0]!;
  assert.deepEqual({ from_page, from_line, from_addon, skip_repeat, frame_id, window_id, from_panel: "from_panel" in env.requests[0]! }, { from_page: true, from_line: true, from_addon: true, skip_repeat: true, frame_id: -44, window_id: 1, from_panel: false });
});
