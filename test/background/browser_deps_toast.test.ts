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
const { reach_bar_toasts, show_toast_on_tab } = await import("../../src/background/browser_deps.ts");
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
