import assert from "node:assert/strict";
import { test } from "node:test";

// A tab with a content script answers, and every other tab rejects as Firefox does when no listener exists.
const live_tabs = new Set([1]);
const iframe_only_tabs = new Set([2]);
const sent: unknown[] = [];
(globalThis as unknown as { browser: unknown }).browser = {
  storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  tabs: {
    sendMessage: async (tab_id: number, message: unknown, options?: { frameId?: number }) => {
      sent.push(message);
      if (iframe_only_tabs.has(tab_id) && options?.frameId !== 0) return "from an iframe";
      if (live_tabs.has(tab_id)) return "from the content script";
      throw new Error("Could not establish connection. Receiving end does not exist.");
    },
  },
  runtime: { onMessage: { addListener() {} }, getURL: (path: string) => `moz-extension://test/${path}` },
};

// Imported after the stub, because browser_deps reads the global when it loads.
const { has_content_script, reach_locked_tabs, send_to_tab } = await import("../../src/background/browser_deps.ts");

const locked = { tabs: new Set([7]), fail_check: false, pushed: [] as unknown[][], answer: "from the locked page" as unknown };
reach_locked_tabs({
  is_locked_tab: async (tab_id) => {
    if (locked.fail_check) throw new Error("storage failed");
    return locked.tabs.has(tab_id);
  },
  send_to_locked_tab: async (tab_id, message, frame_id) => {
    locked.pushed.push([tab_id, message, frame_id]);
    return locked.answer;
  },
});

test("a tab with a content script never reaches the locked page path", async () => {
  locked.pushed.length = 0;
  assert.equal(await send_to_tab(1, { type: "ping" }), "from the content script");
  assert.equal(await has_content_script(1), true);
  assert.deepEqual(locked.pushed, []);
});

test("a send to a locked tab goes to the module once tabs.sendMessage fails, with its frame", async () => {
  locked.pushed.length = 0;
  assert.equal(await send_to_tab(7, { type: "get_selection" }, 0), "from the locked page");
  assert.deepEqual(locked.pushed, [[7, { type: "get_selection" }, 0]]);
  assert.equal(await has_content_script(7), true);
});

test("a tab that is neither keeps the browser's own error, and a failed locked check counts as not locked", async () => {
  locked.pushed.length = 0;
  await assert.rejects(send_to_tab(9, { type: "ping" }), /Receiving end does not exist/);
  assert.equal(await has_content_script(9), false);
  locked.fail_check = true;
  await assert.rejects(send_to_tab(7, { type: "ping" }), /Receiving end does not exist/);
  assert.equal(await has_content_script(7), false);
  locked.fail_check = false;
  assert.deepEqual(locked.pushed, []);
});

test("a tab whose only page code runs in an iframe has no content script", async () => {
  assert.equal(await has_content_script(2), false);
  assert.equal(await has_content_script(2, 5), true, "a key from the iframe asks the iframe");
});

test("an editor result reaches a locked tab through the module, so the field takes it and the register is left alone", async () => {
  const { create_external_editor } = await import("../../src/background/external_editor.ts");
  const { send_editor_done } = await import("../../src/background/browser_deps.ts");
  const saved: string[] = [];
  const store = new Map<string, unknown>();
  const editor = create_external_editor({
    session: { get: async (key) => ({ [key as string]: store.get(key as string) }), set: async (items) => void Object.entries(items).forEach(([key, value]) => store.set(key, value)) },
    client: { editor_start: async () => "job1", editor_collect: async () => ({ done: true, changed: true, text: "edited" }) },
    send_done: send_editor_done,
    save_text: async (_register, text) => void saved.push(text),
    toast: async () => {},
    tab_exists: async () => true,
    private_window_open: async () => false,
    now: () => 0,
    pause: async () => {},
  });
  locked.pushed.length = 0;
  locked.answer = true;
  const answer = await editor.open(7, 0, { type: "editor_open", token: "t1", text: "draft" } as never, undefined, { is_private: false, from_addon: true }, editor.navigation_stamp(7));
  assert.deepEqual(answer, { ok: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(locked.pushed, [[7, { type: "editor_done", token: "t1", text: "edited" }, 0]]);
  assert.deepEqual(saved, []);
  locked.answer = "from the locked page";
});

test("the background hands the editor's results to send_editor_done", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../../src/background/main.ts", import.meta.url), "utf8"), /send_done: send_editor_done,/);
});

test("@selection of a panel loads the page bundle through the panel's own page code and asks again, and the tab is never asked", async () => {
  const asked: unknown[] = [];
  let loaded = false;
  reach_locked_tabs({
    is_locked_tab: async () => true,
    send_to_locked_tab: async () => assert.fail("the locked page"),
    send_to_surface: async (frame_id, message) => {
      const { type, invocations } = message as { type: string; invocations?: { id: string; bundle?: string }[] };
      asked.push([frame_id, type, invocations?.map(({ bundle }) => bundle)]);
      if (type === "run_in_content") loaded = true;
      return type === "get_selection" && loaded ? "chosen in the panel" : undefined;
    },
    is_live_surface: async () => true,
  });
  const { make_router_deps } = await import("../../src/background/browser_deps.ts");
  sent.length = 0;
  assert.equal(await make_router_deps(async () => ({}) as never, {} as never).ask_selection(1, -44), "chosen in the panel");
  assert.deepEqual(asked, [[-44, "get_selection", undefined], [-44, "run_in_content", ["page"]], [-44, "get_selection", undefined]]);
  assert.deepEqual(sent, []);
});

test("a negative frame goes to its surface alone, over a live tab, a locked tab and no tab, and never to the tab", async () => {
  const tabs = (globalThis as unknown as { browser: { tabs: Record<string, unknown> } }).browser.tabs;
  const injected: unknown[] = [];
  tabs.executeScript = async (...args: unknown[]) => void injected.push(args);
  tabs.get = async (tab_id: number) => void injected.push(["tabs.get", tab_id]);
  const route = { is_locked_tab: async () => true, send_to_locked_tab: async () => assert.fail("the locked page") };
  const to_surface: unknown[][] = [];
  const live = { on: true };
  reach_locked_tabs({
    ...route,
    send_to_surface: async (frame_id, message) => {
      to_surface.push([frame_id, message]);
      if (!live.on) throw new Error("the page went away");
      return "from the surface";
    },
    is_live_surface: async () => live.on,
  });
  const { make_router_deps } = await import("../../src/background/browser_deps.ts");
  const deps = make_router_deps(async () => ({}) as never, {} as never);
  sent.length = 0;
  for (const tab_id of [1, 7, 9]) {
    assert.equal(await send_to_tab(tab_id, { type: "get_selection" }, -44), "from the surface");
    assert.equal(await has_content_script(tab_id, -44), true);
    assert.equal(await deps.ask_selection(tab_id, -44), "from the surface");
  }
  assert.ok(to_surface.every(([frame_id]) => frame_id === -44));
  live.on = false;
  for (const tab_id of [1, 7, 9]) {
    await assert.rejects(send_to_tab(tab_id, { type: "ping" }, -44), /went away/);
    assert.equal(await has_content_script(tab_id, -44), false);
    assert.equal(await deps.ask_selection(tab_id, -44), undefined, "no bundle load and no read of the tab by the module");
  }
  // Before the module is wired, and over the one frame id below the panel's that names no surface.
  reach_locked_tabs(route as never);
  await assert.rejects(send_to_tab(1, { type: "ping" }, -44));
  assert.equal(await has_content_script(1, -44), false);
  await assert.rejects(send_to_tab(1, { type: "ping" }, -2));
  assert.deepEqual([sent, injected], [[], []]);
});
