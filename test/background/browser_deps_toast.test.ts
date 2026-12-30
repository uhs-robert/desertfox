import assert from "node:assert/strict";
import { test } from "node:test";

// A locked page: no content script answers, the tab is active, and the bar takes a toast only while `bar.up` is true.
const notified: unknown[] = [];
const bar = { up: false, shown: [] as unknown[] };
(globalThis as unknown as { browser: unknown }).browser = {
  storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  tabs: {
    sendMessage: async () => {
      throw new Error("Could not establish connection. Receiving end does not exist.");
    },
    get: async (tab_id: number) => ({ id: tab_id, active: true, incognito: false, windowId: 1 }),
  },
  windows: { get: async () => ({ state: "normal" }) },
  extension: { isAllowedIncognitoAccess: async () => false },
  notifications: { create: async (options: unknown) => void notified.push(options) },
  runtime: { onMessage: { addListener() {} }, getURL: (path: string) => `moz-extension://test/${path}` },
};

// Imported after the stub, because browser_deps reads the global when it loads.
const { make_router_deps, reach_bar_toasts, show_toast_on_tab } = await import("../../src/background/browser_deps.ts");
reach_bar_toasts({ show_toast: async (_tab_id, _is_private, _allow_private, text) => bar.up && (bar.shown.push(text), true) });

test("a toast without the desktop fallback reaches the bar when it is up, and nothing at all when it is off", async () => {
  bar.up = true;
  await show_toast_on_tab({ tab_id: 3 }, "module_notice.copied_chars", "Copied 2 characters", "success", { desktop_fallback: false });
  assert.deepEqual(bar.shown, ["Copied 2 characters"]);
  bar.up = false;
  await show_toast_on_tab({ tab_id: 3 }, "module_notice.copied_chars", "Copied 2 characters", "success", { desktop_fallback: false });
  assert.deepEqual(notified, [], "no desktop notification");
  await show_toast_on_tab({ tab_id: 3 }, "copy_page", "Copied the address", "success");
  assert.equal(notified.length, 1, "a toast with the fallback still notifies");
});

test("the refusal path, which a key that came too late takes, uses the bar when it is up and a desktop notification when it is off", async () => {
  const { show_refusal } = make_router_deps(async () => assert.fail("a refusal reads no config"), {} as never);
  const late_key = { id: "browser_module.late_key", message: "Press it again" };
  const before = { shown: bar.shown.length, notified: notified.length };
  bar.up = true;
  assert.equal(await show_refusal(3, late_key), "bar");
  assert.deepEqual([bar.shown.length, notified.length], [before.shown + 1, before.notified]);
  bar.up = false;
  assert.equal(await show_refusal(3, late_key), "notification");
  assert.equal(notified.length, before.notified + 1);
  assert.equal((notified.at(-1) as { message: string }).message, "Press it again");
});

test("a notice for another add-on's tab page loses its text before it is sent, and one for a web page keeps it", async () => {
  const sent: string[] = [];
  const { deliver_toast } = await import("../../src/background/refusal.ts");
  const channels = (addon: boolean) => ({ send_to_tab: async (_tab: number, message: unknown) => void sent.push((message as { refusal: { message: string } }).refusal.message), shows_addon_page: async () => addon, notify: async () => undefined });
  await deliver_toast(channels(true), 3, { id: "copy_page", message: "Copied secret words" }, "success", 0, 19);
  await deliver_toast(channels(true), 3, { id: "x", message: "No mark named secret" }, "error");
  await deliver_toast(channels(false), 3, { id: "copy_page", message: "Copied secret words" }, "success", 0, 19);
  assert.deepEqual(sent, ["Copied 19 characters", "Failed", "Copied secret words"]);
});

test("show_toast_on_tab asks the tab's address, so a tab on another add-on's page gets the plain text", async () => {
  const tabs = (globalThis as unknown as { browser: { tabs: { get: (id: number) => Promise<unknown>; sendMessage: (id: number, message: unknown) => Promise<unknown> } } }).browser.tabs;
  const sent: string[] = [];
  const get = tabs.get;
  tabs.get = async (tab_id: number) => ({ ...((await get(tab_id)) as object), url: "moz-extension://vault/page.html" });
  tabs.sendMessage = async (_id: number, message: unknown) => void sent.push((message as { refusal: { message: string } }).refusal.message);
  await show_toast_on_tab({ tab_id: 3 }, "copy_page", "Copied secret words", "success", { copied_chars: 19 });
  assert.deepEqual(sent, ["Copied 19 characters"]);
});
