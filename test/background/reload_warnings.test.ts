import assert from "node:assert/strict";
import { test } from "node:test";
import { reach_snapshot_settled } from "../../src/background/browser_deps.ts";
import { count_warnings_after_reload } from "../../src/background/reload_warnings.ts";
import { BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY, WARNINGS_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";

const local = new Map<string, unknown>();
const session = new Map<string, unknown>();
const area = (data: Map<string, unknown>) => ({ get: async (key: string) => (data.has(key) ? { [key]: data.get(key) } : {}) });
Object.assign(globalThis, { browser: { storage: { local: area(local), session: area(session) } } });

const reset = () => {
  local.set(WARNINGS_STORAGE_KEY, ["config warning"]);
  session.delete(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY);
  reach_snapshot_settled(undefined);
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the count waits for the snapshot write and then counts the config and the snapshot warnings", async () => {
  reset();
  reach_snapshot_settled(async () => {
    await pause(20);
    session.set(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY, ["snapshot warning"]);
  });
  assert.equal(await count_warnings_after_reload(1), 2);
});

test("with the module unwired the count is the stored config list, at once", async () => {
  reset();
  const started = Date.now();
  assert.equal(await count_warnings_after_reload(0, 5000), 1);
  assert.ok(Date.now() - started < 1000);
});

test("a stuck write gives up after the wait and counts what is stored", async () => {
  reset();
  session.set(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY, ["old line"]);
  reach_snapshot_settled(() => new Promise<void>(() => undefined));
  const started = Date.now();
  assert.equal(await count_warnings_after_reload(1, 50), 2);
  assert.ok(Date.now() - started < 1000);
});

test("a failing write still counts what is stored and never throws", async () => {
  reset();
  reach_snapshot_settled(async () => {
    throw new Error("session quota");
  });
  assert.equal(await count_warnings_after_reload(1), 1);
});

test("unreadable storage gives the config's own count", async () => {
  reset();
  const saved = (globalThis as { browser: unknown }).browser;
  Object.assign(globalThis, { browser: { storage: { local: { get: async () => { throw new Error("gone"); } }, session: area(session) } } });
  assert.equal(await count_warnings_after_reload(3), 3);
  Object.assign(globalThis, { browser: saved });
});
