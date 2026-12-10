import assert from "node:assert/strict";
import { test } from "node:test";
import { LIST_KIND_HEADS } from "../../src/cmdline/list_kind_heads.ts";
import { LIST_KINDS } from "../../src/cmdline/list_kinds.ts";
import { create_list_ops_loader } from "../../src/cmdline/list_ops_loader.ts";
import { LIST_OPS_FILE, LIST_OPS_GLOBAL } from "../../src/cmdline/list_ops_types.ts";
import type { RowKind } from "../../src/shared/completion/sources.ts";

// The lifecycle (loading, failure, close) is tested once, in chunk_loader.test.ts. This checks the wrapper's own file and global.
test("the loader adds the chunk's script tag and hands back what the chunk puts on its global", async (t) => {
  const api = {};
  const tags: { src: string; onload: () => void }[] = [];
  t.after(() => void delete (globalThis as Record<string, unknown>)[LIST_OPS_GLOBAL]);
  const doc = { head: { append: (tag: (typeof tags)[number]) => void tags.push(tag) }, createElement: () => ({}) };
  let ready_count = 0;
  const loader = create_list_ops_loader(doc as never, () => void ready_count++);
  assert.deepEqual(loader.read("list"), { ready: false, failed: false });
  assert.equal(tags[0]!.src, LIST_OPS_FILE);
  (globalThis as Record<string, unknown>)[LIST_OPS_GLOBAL] = api;
  tags[0]!.onload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ready_count, 1);
  assert.deepEqual(loader.read("list"), { ready: true, api });
});

// The page reads the heads before the chunk lands, and the chunk acts on its own table. They must name the same verbs.
test("the verb ids the page knows before the chunk loads match the chunk's kinds table", () => {
  const kinds = Object.keys(LIST_KINDS) as RowKind[];
  assert.deepEqual(Object.keys(LIST_KIND_HEADS).sort(), [...kinds].sort());
  for (const kind of kinds) assert.deepEqual([...LIST_KIND_HEADS[kind].verbs].sort(), Object.keys(LIST_KINDS[kind].verbs).sort(), kind);
});
