import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

// The .mjs modules carry no types, so they load through a dynamic import.
const { mark_reload_pending, reload_stored } = await import(join(import.meta.dirname, "harness.mjs"));

type Stored = Record<string, unknown>;
const MODULE_ON = { source: "files", settings: { browser_module: true } };

// The part of browser.storage.local the functions use. `stored` holds what a reader sees now.
function create_storage(stored: Stored) {
  return {
    stored,
    get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter((key) => key in stored).map((key) => [key, stored[key]])),
    set: async (values: Stored) => void Object.assign(stored, values),
    remove: async (key: string) => void delete stored[key],
  };
}
const loaded_storage = () => create_storage({ desertfox_files_config: { built: 1 }, desertfox_config_status: MODULE_ON });
// The two writes of a reload, in the background's order.
const publish = (storage: ReturnType<typeof create_storage>) => storage.set({ desertfox_config_status: MODULE_ON });
const store_files = (storage: ReturnType<typeof create_storage>) => storage.set({ desertfox_files_config: { built: 1 } });

test("the browser module stays on while a reload is pending", async () => {
  const storage = loaded_storage();
  await mark_reload_pending(storage);
  const status = storage.stored["desertfox_config_status"] as typeof MODULE_ON | undefined;
  assert.equal(status?.settings.browser_module, true);
  assert.equal(status?.source, "files");
});

test("the values from before a reload do not count, and a reload to the same config does", async () => {
  const storage = loaded_storage();
  await mark_reload_pending(storage);
  assert.equal(await reload_stored(storage), false);
  await publish(storage);
  assert.equal(await reload_stored(storage), false, "the status alone counted");
  await store_files(storage);
  assert.equal(await reload_stored(storage), true);
});

test("an earlier reload that publishes between the two writes of the marking and stores its files late does not count", async () => {
  const storage = loaded_storage();
  let earlier_published = false;
  // The earlier reload publishes right after the marking's first write.
  const publish_after = <Args extends unknown[]>(write: (...args: Args) => Promise<void>) => async (...args: Args) => {
    await write(...args);
    if (!earlier_published) {
      earlier_published = true;
      Object.assign(storage.stored, { desertfox_config_status: MODULE_ON });
    }
  };
  await mark_reload_pending({ ...storage, set: publish_after(storage.set), remove: publish_after(storage.remove) });
  assert.ok(earlier_published);
  await store_files(storage);
  assert.equal(await reload_stored(storage), false);
});

test("the files config alone does not count, as an earlier reload can write it late", async () => {
  const storage = loaded_storage();
  await mark_reload_pending(storage);
  await store_files(storage);
  assert.equal(await reload_stored(storage), false);
});

test("a lost reload leaves a status behind, and the next one is waited for anew", async () => {
  const storage = loaded_storage();
  await mark_reload_pending(storage);
  assert.ok(storage.stored["desertfox_config_status"], "the lost reload left no status");
  await mark_reload_pending(storage);
  assert.equal(await reload_stored(storage), false);
  await publish(storage);
  await store_files(storage);
  assert.equal(await reload_stored(storage), true);
});

test("with no status stored yet the reload waits for the first one", async () => {
  const storage = create_storage({});
  await mark_reload_pending(storage);
  assert.equal(await reload_stored(storage), false);
  await store_files(storage);
  assert.equal(await reload_stored(storage), false);
  await publish(storage);
  assert.equal(await reload_stored(storage), true);
});
