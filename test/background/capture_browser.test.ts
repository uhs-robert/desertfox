import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { capture_deps } from "../../src/background/capture_browser.ts";

type Delta = { id: number; state?: { current: string } };
const globals = globalThis as Record<string, unknown>;

function stub({ download }: { download: (send: (delta: Delta) => void) => Promise<number> }) {
  const listeners = new Set<(delta: Delta) => void>();
  const revoked: string[] = [];
  const send = (delta: Delta) => listeners.forEach((listener) => listener(delta));
  globals.browser = {
    downloads: {
      onChanged: { addListener: (listener: (delta: Delta) => void) => listeners.add(listener), removeListener: (listener: (delta: Delta) => void) => listeners.delete(listener) },
      download: () => download(send),
    },
  };
  const revoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (address) => (revoked.push(address), revoke.call(URL, address));
  return { send, listeners, revoked, restore: () => (URL.revokeObjectURL = revoke) };
}
const save = () => capture_deps.save(new ArrayBuffer(4), "a.png", false);
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a save settles only at its own download's end, and then frees the address and the listener", async () => {
  const { send, listeners, revoked, restore } = stub({ download: async () => 7 });
  let saved = false;
  const saving = save().then(() => (saved = true));
  await tick();
  send({ id: 8, state: { current: "complete" } });
  send({ id: 7, state: { current: "in_progress" } });
  await tick();
  assert.deepEqual([saved, revoked.length], [false, 0]);
  send({ id: 7, state: { current: "complete" } });
  await saving;
  assert.deepEqual([saved, revoked.length, listeners.size], [true, 1, 0]);
  restore();
});

test("a download that ends before its id is known settles the save", async () => {
  const { listeners, restore } = stub({ download: async (send) => (send({ id: 7, state: { current: "complete" } }), 7) });
  await save();
  assert.equal(listeners.size, 0);
  restore();
});

test("a refused or interrupted download fails the save and leaks nothing", async () => {
  for (const download of [
    () => Promise.reject(new Error("denied")),
    async (send: (delta: Delta) => void) => (setTimeout(() => send({ id: 7, state: { current: "interrupted" } }), 1), 7),
    async (send: (delta: Delta) => void) => (send({ id: 7, state: { current: "interrupted" } }), 7),
  ]) {
    const { listeners, revoked, restore } = stub({ download });
    await assert.rejects(save());
    assert.deepEqual([revoked.length, listeners.size], [1, 0]);
    restore();
  }
});

type Commit = { tabId: number; frameId: number; transitionQualifiers: string[] };
// As Firefox does, a listener added again is kept once.
function commits() {
  const listeners = new Set<(commit: Commit) => void>();
  return { webNavigation: { onCommitted: { addListener: (listener: (commit: Commit) => void) => listeners.add(listener) } }, commit: (commit: Commit) => listeners.forEach((listener) => listener(commit)) };
}

test("the layers are hidden and shown with one fixed sheet, in every frame, and a page that refuses it is captured as it is", async () => {
  const calls: unknown[][] = [];
  const sheet_of = (call: unknown[]) => call[2];
  globals.browser = { ...commits(), tabs: { insertCSS: async (...args: unknown[]) => void calls.push(["insert", ...args]), removeCSS: async (...args: unknown[]) => void calls.push(["remove", ...args]) } };
  await capture_deps.hide_layers(7);
  await capture_deps.show_layers(7);
  assert.deepEqual(calls.map(([name, tab_id]) => [name, tab_id]), [["insert", 7], ["remove", 7]]);
  assert.deepEqual(sheet_of(calls[0]!), sheet_of(calls[1]!));
  assert.equal((sheet_of(calls[0]!) as { allFrames: boolean }).allFrames, true);
  globals.browser = { ...commits(), tabs: { insertCSS: () => Promise.reject(new Error("Missing host permission")), removeCSS: () => Promise.reject(new Error("gone")) } };
  await capture_deps.hide_layers(7);
  await capture_deps.show_layers(7);
});

test("after a capture, each frame that Back or Forward shows again loses the sheet, once and by its own frame id", async () => {
  const removed: { tab_id: number; details: Record<string, unknown> }[] = [];
  const inserted: Record<string, unknown>[] = [];
  const { webNavigation, commit } = commits();
  globals.browser = {
    webNavigation,
    tabs: {
      insertCSS: async (_tab_id: number, details: Record<string, unknown>) => void inserted.push(details),
      removeCSS: (tab_id: number, details: Record<string, unknown>) => (removed.push({ tab_id, details }), Promise.reject(new Error("the frame is gone"))),
    },
  };
  await capture_deps.hide_layers(7);
  await capture_deps.hide_layers(7);
  commit({ tabId: 7, frameId: 0, transitionQualifiers: [] });
  assert.equal(removed.length, 0, "a new page has no sheet");
  commit({ tabId: 7, frameId: 0, transitionQualifiers: ["forward_back"] });
  commit({ tabId: 7, frameId: 12, transitionQualifiers: ["forward_back"] });
  await tick();
  assert.deepEqual(removed.map(({ tab_id, details }) => [tab_id, details.frameId, details.allFrames]), [[7, 0, false], [7, 12, false]]);
  // Firefox finds the sheet by its text and origin.
  for (const { details } of removed) assert.deepEqual([details.code, details.cssOrigin], [inserted[0]!.code, inserted[0]!.cssOrigin]);
});
