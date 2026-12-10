import assert from "node:assert/strict";
import { test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";
import { browser_macro_recorder } from "../../src/background/macro_recorder.ts";
import { ADDON_PANEL_KEYS, ADDON_POPUP_KEYS } from "../../src/shared/key_sets.ts";

type Sender = browser.runtime.MessageSender;
const session = new Map<string, unknown>();
Object.assign(globalThis, {
  browser: {
    storage: {
      session: {
        get: async (key: string) => (session.has(key) ? { [key]: session.get(key) } : {}),
        set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => session.set(key, value)),
        remove: async (key: string) => void session.delete(key),
      },
    },
    tabs: { query: async () => [] },
    runtime: { getURL: (path: string) => `moz-extension://own/${path}` },
  },
});

const PDF = "https://example.org/paper.pdf";
const sender_of = (tab: Partial<browser.tabs.Tab> | undefined, extra: Partial<Sender> = {}): Sender => ({ id: "x", frameId: 0, url: "https://page.says/", ...(tab && { tab: tab as browser.tabs.Tab }), ...extra });

function handler(options: { locked?: boolean; bar?: boolean; insert_held?: boolean } = {}) {
  const asked: unknown[][] = [];
  const deps = {
    is_locked_tab: async (tab_id: number) => (asked.push(["is_locked_tab", tab_id]), options.locked ?? true),
    browser_module: { bar_active: async () => options.bar ?? false },
    tab_insert: { join: async (tab_id: number, frame_id: number) => (asked.push(["insert", tab_id, frame_id]), options.insert_held ?? false) },
    tab_media: { join: async () => (asked.push(["media"]), true) },
    tab_item: { join: async () => (asked.push(["item"]), true) },
  } as unknown as ContentDeps;
  return { asked, run: (request: { join: boolean }, sender: Sender) => content_handlers(deps).read_keymap_state.run({ type: "read_keymap_state", ...request }, sender as never) };
}

test("the state holds the tab's own address, never one the message or the sender's url names", async () => {
  const { run } = handler();
  const state = (await run({ join: false, url: "https://evil.test/" } as never, sender_of({ id: 7, url: PDF })))!;
  assert.deepEqual(state, { address: PDF });
});

test("a tab that is not locked, or has no address, gets nothing", async () => {
  assert.equal(await handler({ locked: false }).run({ join: true }, sender_of({ id: 7, url: PDF })), undefined);
  assert.equal(await handler().run({ join: true }, sender_of({ id: 7 })), undefined);
  assert.equal(await handler().run({ join: true }, sender_of(undefined)), undefined);
});

test("only the insert join is asked, with the top frame, and only on a first ask", async () => {
  const held = handler({ insert_held: true });
  assert.deepEqual(await held.run({ join: true }, sender_of({ id: 7, url: PDF })), { address: PDF, join: "insert" });
  assert.deepEqual(held.asked.filter(([name]) => name === "insert"), [["insert", 7, 0]]);
  const again = handler({ insert_held: true });
  assert.deepEqual(await again.run({ join: false }, sender_of({ id: 7, url: PDF })), { address: PDF });
  assert.deepEqual(again.asked.filter(([name]) => name === "insert"), []);
  // With no insert hold, the media and item holds are never asked: the call has no document id to ask them with.
  const none = handler({ insert_held: false });
  assert.deepEqual(await none.run({ join: true }, sender_of({ id: 7, url: PDF }, { documentId: "doc" } as never)), { address: PDF });
  assert.equal(none.asked.some(([name]) => name === "media" || name === "item"), false);
});

test("the bar flag and the register of the macro being recorded come with the state, the private one for a private tab", async () => {
  const { run } = handler({ bar: true });
  await browser_macro_recorder.start("a", false);
  await browser_macro_recorder.start("p", true);
  assert.deepEqual(await run({ join: false }, sender_of({ id: 7, url: PDF })), { address: PDF, recording: "a", bar: true });
  assert.deepEqual(await run({ join: false }, sender_of({ id: 8, url: PDF, incognito: true })), { address: PDF, recording: "p", bar: true });
  await browser_macro_recorder.stop(false);
  await browser_macro_recorder.stop(true);
  assert.deepEqual(await run({ join: false }, sender_of({ id: 7, url: PDF })), { address: PDF, bar: true });
});

test("a tab page of another add-on is told so, and DesertFox's own page and a web page are not", async () => {
  const { run } = handler({ locked: true });
  const addon = "moz-extension://vault/page.html";
  assert.deepEqual(await run({ join: false }, sender_of({ id: 7, url: addon }, { url: addon })), { address: addon, addon_page: true });
  assert.deepEqual(await run({ join: false }, sender_of({ id: 7, url: "moz-extension://own/help.html" }, { url: "moz-extension://own/help.html" })), { address: "moz-extension://own/help.html" });
  assert.deepEqual(await run({ join: false }, sender_of({ id: 7, url: PDF }, { url: PDF })), { address: PDF });
});

test("a web subframe inside another add-on's tab is told it is an add-on page, and one in a web tab is not", async () => {
  const { run } = handler({ locked: true });
  const addon = "moz-extension://vault/page.html";
  assert.deepEqual(await run({ join: false }, sender_of({ id: 7, url: addon }, { url: "https://frame.test/", frameId: 3 })), { address: addon, addon_page: true });
  assert.deepEqual(await run({ join: false }, sender_of({ id: 7, url: PDF }, { url: "https://frame.test/", frameId: 3 })), { address: PDF });
});

test("only the sender's frame says that a page is a panel: a tab page that names one gets its tab's answer byte for byte", async () => {
  const { run } = handler({ locked: true });
  const plain_answer = JSON.stringify(await run({ join: false }, sender_of({ id: 7, url: PDF })));
  assert.equal(plain_answer, JSON.stringify({ address: PDF }));
  for (const claim of [{ own: ADDON_PANEL_KEYS }, { surface: 42, frameId: -44, surface_kind: 1, address: "moz-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/" }]) {
    assert.equal(JSON.stringify(await run({ join: false, ...claim } as never, sender_of({ id: 7, url: PDF }))), plain_answer);
  }
});

test("a panel or popup of another add-on gets its own address, its keys and a bar that is always up, and nothing of the tab or the real bar, locked or not", async () => {
  const address = "moz-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/";
  await browser_macro_recorder.start("a", false);
  for (const locked of [true, false]) {
    for (const bar of [true, false]) {
      const { asked, run } = handler({ locked, bar, insert_held: true });
      // With `bar` the page code draws no badge and reports its mode and keys, whatever the bar does.
      const sent = (surface_kind?: string) => ({ tab: { id: 7, url: PDF, incognito: false }, frameId: -44, url: address, ...(surface_kind && { surface_kind }) }) as never;
      assert.deepEqual(await run({ join: true }, sent("sidebar")), { address, own: ADDON_PANEL_KEYS, bar: true, kind: "sidebar" });
      assert.deepEqual(await run({ join: true }, sent("popup")), { address, own: ADDON_POPUP_KEYS, bar: true, kind: "popup" });
      assert.deepEqual(await run({ join: true }, sent()), { address, own: ADDON_POPUP_KEYS, bar: true }, "a surface of no known kind");
      assert.deepEqual(asked, []);
    }
  }
  await browser_macro_recorder.stop(false);
});
