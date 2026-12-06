import assert from "node:assert/strict";
import { test } from "node:test";
import { create_setting_completion_loader } from "../../src/cmdline/setting_completion_loader.ts";
import { SETTING_COMPLETION_FILE, SETTING_COMPLETION_GLOBAL } from "../../src/cmdline/setting_completion_types.ts";

// The lifecycle (loading, failure, close) is tested once, in chunk_loader.test.ts. This checks the wrapper's own file and global.
test("the loader adds the chunk's script tag and hands back what the chunk puts on its global", async (t) => {
  const api = {};
  const tags: { src: string; onload: () => void }[] = [];
  t.after(() => void delete (globalThis as Record<string, unknown>)[SETTING_COMPLETION_GLOBAL]);
  const doc = { head: { append: (tag: (typeof tags)[number]) => void tags.push(tag) }, createElement: () => ({}) };
  let ready_count = 0;
  const loader = create_setting_completion_loader(doc as never, () => void ready_count++);
  assert.deepEqual(loader.read("set "), { ready: false, failed: false });
  assert.equal(tags[0]!.src, SETTING_COMPLETION_FILE);
  (globalThis as Record<string, unknown>)[SETTING_COMPLETION_GLOBAL] = api;
  tags[0]!.onload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ready_count, 1);
  assert.deepEqual(loader.read("set "), { ready: true, api });
});
