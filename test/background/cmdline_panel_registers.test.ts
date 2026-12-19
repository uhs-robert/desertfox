// The registers of the command line panel over a locked page. Its page has no tab, so the background reads who it is from the panel's record: the tab it opened over, that tab's privacy and the add-on whose page it was.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_cmdline_panel } from "../../src/background/cmdline_panel.ts";
import type { PanelTab } from "../../src/background/cmdline_panel.ts";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";
import { other_addon_origin_of, is_other_addon_page } from "../../src/background/text_origin.ts";

const ID = "test@desertfox";
const ORIGIN = "moz-extension://own/";
const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const WEB_URL = "https://example.org/";
const VAULT = "moz-extension://vault";
const OTHER_VAULT = "moz-extension://other";

function make_area() {
  const values = new Map<string, unknown>();
  return {
    get: async (keys?: string | string[] | null) => {
      const wanted = keys === null || keys === undefined ? [...values.keys()] : typeof keys === "string" ? [keys] : keys;
      return Object.fromEntries(wanted.filter((key) => values.has(key)).map((key) => [key, structuredClone(values.get(key))]));
    },
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => values.delete(key)),
  };
}
const { storage } = { storage: { local: make_area(), session: make_area() } };
Object.assign(globalThis, { browser: { runtime: { getURL: (path: string) => ORIGIN + path }, storage } });

type Sender = browser.runtime.MessageSender;
const web_tab = (incognito = false): Sender => ({ url: WEB_URL, frameId: 0, tab: { id: 1, windowId: 1, url: WEB_URL, incognito } as never });
const addon_page = (origin: string): Sender => ({ url: `${origin}/panel.html`, frameId: 0, tab: { id: 2, windowId: 1, url: `${origin}/panel.html`, incognito: false } as never });
const panel_page = (key = KEY): Sender => ({ id: ID, url: `${ORIGIN}cmdline.html?panel=${key}` });


// A panel over `tab`, its page claimed, and the three register requests as that page sends them.
async function panel_over(tab: PanelTab) {
  const tabs: { [tab_id: number]: PanelTab } = { [tab.tab_id]: tab };
  const panel = create_cmdline_panel({
    session: make_area() as never,
    extension_id: ID,
    page_url: `${ORIGIN}cmdline.html`,
    is_other_addon_page: (address) => is_other_addon_page(address, ORIGIN),
    addon_origin_of: (address) => other_addon_origin_of(address, ORIGIN),
    get_tab: async (tab_id) => tabs[tab_id],
    read_place: async () => "bottom",
    module_takes_place: async () => false,
    module_keeps_escape: async () => true,
    module_holds_keys: async () => true,
    call: async () => ({ ok: true, value: JSON.stringify({ key: KEY, typed: "" }) }),
    open_line: async () => ({}) as never,
    push: async () => undefined,
  });
  const handlers = content_handlers({ cmdline_panel: panel, get_config: () => Promise.resolve({}) } as unknown as ContentDeps);
  assert.equal(await panel.open(tab.tab_id, ""), true);
  assert.ok(await panel.opened(panel_page()));
  const send = (type: "register_read" | "register_write" | "register_yank", extra: Record<string, unknown>, sender: Sender) => (handlers[type] as unknown as { run: (request: unknown, sender: Sender) => Promise<unknown> }).run({ type, ...extra }, sender);
  return {
    panel,
    read: (name: string, sender: Sender = panel_page()) => send("register_read", { name }, sender),
    yank: (name: string, text: string, sender: Sender = panel_page()) => send("register_yank", { name, text }, sender),
    write: (name: string, text: string, sender: Sender = panel_page()) => send("register_write", { name, text }, sender),
  };
}

const text = (value: unknown) => (value as { text?: string } | undefined)?.text;
const locked = (extra: Partial<PanelTab> = {}): PanelTab => ({ tab_id: 7, window_id: 1, incognito: false, url: "about:preferences", ...extra });

test("the panel over a normal window's locked page yanks and puts as a page of that window does", async () => {
  const line = await panel_over(locked());
  assert.deepEqual(await line.yank('"', "one"), { ok: true });
  assert.equal(text(await line.read('"')), "one");
  assert.equal(text(await line.read('"', web_tab())), "one", "the same register a web page of a normal window reads");
  assert.deepEqual(await line.write("a", "named"), { ok: true });
  assert.equal(text(await line.read("a", web_tab())), "named");
});

test("the panel over a private window's page reads and writes the private registers, which a normal window never sees", async () => {
  const line = await panel_over(locked({ tab_id: 9, incognito: true }));
  await line.write("p", "secret");
  assert.equal(text(await line.read("p")), "secret");
  assert.equal(text(await line.read("p", web_tab(true))), "secret", "the private window's own pages read it");
  assert.equal(await line.read("p", web_tab(false)), undefined, "a normal window's page does not");
  await line.yank('"', "private text");
  assert.notEqual(text(await line.read('"', web_tab(false))), "private text");
});

test("the panel over an add-on's page uses that add-on's private unnamed register and never the shared one", async () => {
  const shared = await panel_over(locked({ tab_id: 5 }));
  await shared.yank('"', "shared text");
  const line = await panel_over({ tab_id: 8, window_id: 1, incognito: false, url: `${VAULT}/panel.html` });
  assert.deepEqual(await line.yank('"', "vault text"), { ok: true });
  assert.equal(text(await line.read('"')), "vault text", "the add-on's own page reads it back");
  assert.equal(text(await line.read('"', addon_page(VAULT))), "vault text", "the add-on's own page code shares it with the panel");
  assert.equal(text(await line.read('"', web_tab())), "shared text", "a website still reads the shared register, not the add-on's text");
  assert.notEqual(text(await line.read('"', addon_page(OTHER_VAULT))), "vault text", "another add-on does not read it");
  assert.notEqual(text(await shared.read('"')), "vault text", "a panel over a locked page of the browser does not either");
});

test("a page that is not the recorded panel has no register, and a closed panel's page loses it", async () => {
  const line = await panel_over(locked());
  assert.equal(await line.read('"', panel_page("7c9e6679-7425-40de-944b-e07fc1f90ae7")), undefined, "another key");
  assert.equal(await line.read('"', { id: "other@addon", url: panel_page().url }), undefined, "another extension");
  assert.equal(await line.read('"', {}), undefined, "no address");
  await line.panel.closed(panel_page());
  assert.equal(await line.read('"'), undefined);
  assert.equal(await line.yank('"', "late"), undefined);
});

test("a sender with a tab cannot borrow the panel's origin", async () => {
  const line = await panel_over(locked({ tab_id: 11, incognito: true }));
  await line.write("s", "private text");
  const spoof: Sender = { ...panel_page(), tab: { id: 11, windowId: 1, incognito: false } as never, frameId: 0 };
  assert.equal(await line.read("s", spoof), undefined, "a tab sender is read by its own tab's privacy, never the panel's record");
});
