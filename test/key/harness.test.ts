import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { make_tmp_dir } from "../support/tmp_dir.ts";

// The .mjs modules carry no types, so they load through a dynamic import.
const { changed_config_files, mark_reload_pending, reload_stored, restore_config_files } = await import(join(import.meta.dirname, "harness.mjs"));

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

// A base folder and a copy of it, as a piece starts.
function config_pair(t: TestContext) {
  const root = make_tmp_dir("harness-config-", t);
  const base = join(root, "base");
  mkdirSync(join(base, "themes"), { recursive: true });
  writeFileSync(join(base, "settings.toml"), "which_key_delay_ms = 100\n");
  const config = join(root, "config");
  cpSync(base, config, { recursive: true });
  return { base, config };
}

test("a piece's write to the config folder does not reach the next piece", (t) => {
  const { base, config } = config_pair(t);
  assert.deepEqual(changed_config_files(base, config), []);

  // What a piece's saved :set leaves: an edited file, a new file, and the host's lock and temp dotfiles.
  writeFileSync(join(config, "settings.toml"), 'theme = "dusk"\n');
  writeFileSync(join(config, "themes", "dusk.toml"), "x = 1\n");
  writeFileSync(join(config, ".settings.lock"), "");
  writeFileSync(join(config, ".settings-1.tmp"), "x");
  assert.deepEqual(changed_config_files(base, config), ["settings.toml", join("themes", "dusk.toml")]);

  restore_config_files(base, config);
  assert.deepEqual(changed_config_files(base, config), []);
  assert.equal(readFileSync(join(config, "settings.toml"), "utf8"), "which_key_delay_ms = 100\n");
  assert.equal(existsSync(join(config, "themes", "dusk.toml")), false);
});

test("autoconfig.toml at the top of the folder is not a change", (t) => {
  const { base, config } = config_pair(t);
  writeFileSync(join(config, "autoconfig.toml"), "# note\n");
  assert.deepEqual(changed_config_files(base, config), []);
});

test("a file the base lacks is removed, and a file the base has comes back", (t) => {
  const { base, config } = config_pair(t);
  writeFileSync(join(config, "extra.toml"), "x = 1\n");
  rmSync(join(config, "settings.toml"));
  restore_config_files(base, config);
  assert.equal(existsSync(join(config, "extra.toml")), false);
  assert.equal(readFileSync(join(config, "settings.toml"), "utf8"), "which_key_delay_ms = 100\n");
});

test("a folder the base lacks is removed with what is in it", (t) => {
  const { base, config } = config_pair(t);
  mkdirSync(join(config, "empty_dir"));
  mkdirSync(join(config, "made_dir", "inner"), { recursive: true });
  writeFileSync(join(config, "made_dir", "inner", "a.toml"), "x = 1\n");
  assert.ok(changed_config_files(base, config).includes("empty_dir/"));
  restore_config_files(base, config);
  assert.equal(existsSync(join(config, "empty_dir")), false);
  assert.equal(existsSync(join(config, "made_dir")), false);
  assert.deepEqual(changed_config_files(base, config), []);
});
