import assert from "node:assert/strict";
import { test } from "node:test";
import { create_setting_completion_loader } from "../../src/cmdline/setting_completion_loader.ts";
import { SETTING_COMPLETION_FILE, SETTING_COMPLETION_GLOBAL } from "../../src/cmdline/setting_completion_types.ts";

const API = { SETTING_COMPLETION: [] };

// A stand-in document whose script tags settle when the test says so. `settle` answers the oldest open tag.
function setup(t: { after: (fn: () => void) => void }) {
  const tags: { src: string; onload: () => void; onerror: () => void }[] = [];
  let ready_count = 0;
  t.after(() => void delete (globalThis as Record<string, unknown>)[SETTING_COMPLETION_GLOBAL]);
  const doc = { head: { append: (tag: (typeof tags)[number]) => void tags.push(tag) }, createElement: () => ({}) };
  const loader = create_setting_completion_loader(doc as never, () => void ready_count++);
  const settle = async (loads: boolean) => {
    const tag = tags.shift()!;
    if (loads) {
      (globalThis as Record<string, unknown>)[SETTING_COMPLETION_GLOBAL] = API;
      tag.onload();
    } else tag.onerror();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { tags, loader, settle, ready: () => ready_count };
}

test("the first read starts the load, a second read while it loads does not, and the landed rows are kept", async (t) => {
  const { tags, loader, settle, ready } = setup(t);
  assert.deepEqual(loader.read("set "), { ready: false, failed: false });
  assert.deepEqual(loader.read("set w"), { ready: false, failed: false });
  assert.deepEqual([tags.length, tags[0]!.src], [1, SETTING_COMPLETION_FILE]);
  await settle(true);
  assert.equal(ready(), 1);
  assert.deepEqual(loader.read("set w"), { ready: true, api: API });
  assert.deepEqual(loader.read("set wh"), { ready: true, api: API });
  assert.equal(tags.length, 0, "loaded once");
});

test("a failed load refreshes once, does not retry for the same text, and a later text loads again", async (t) => {
  const { tags, loader, settle, ready } = setup(t);
  loader.read("set ");
  await settle(false);
  assert.equal(ready(), 1);
  assert.deepEqual(loader.read("set "), { ready: false, failed: true });
  assert.equal(tags.length, 0, "the refresh after the failure starts no load");
  assert.deepEqual(loader.read("set w"), { ready: false, failed: false });
  assert.equal(tags.length, 1, "a typed key tries again");
  await settle(true);
  assert.deepEqual(loader.read("set w"), { ready: true, api: API });
});

test("a line that closes while the chunk loads is not refreshed when it lands", async (t) => {
  const { loader, settle, ready } = setup(t);
  loader.read("set ");
  loader.close();
  await settle(true);
  assert.equal(ready(), 0);
});

test("a closed line starts no load", (t) => {
  const { tags, loader } = setup(t);
  loader.close();
  assert.deepEqual(loader.read("set "), { ready: false, failed: false });
  assert.equal(tags.length, 0);
});

test("a chunk that loads without its global is a failed load, not a loop of new tags", async (t) => {
  const { tags, loader, ready } = setup(t);
  loader.read("set ");
  tags.shift()!.onload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ready(), 1);
  assert.deepEqual(loader.read("set "), { ready: false, failed: true });
  assert.equal(tags.length, 0);
});
