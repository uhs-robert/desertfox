import assert from "node:assert/strict";
import { test } from "node:test";
import { create_finder_loader } from "../../src/cmdline/finder_loader.ts";
import { FINDER_FILE, FINDER_GLOBAL } from "../../src/cmdline/finder_types.ts";
import type { CommandMeta } from "../../src/shared/command.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import type { FinderSource } from "../../src/shared/completion/sources.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";

// The lifecycle (loading, failure, close) is tested once, in chunk_loader.test.ts. This checks the wrapper's own file and global.
test("the loader adds the chunk's script tag and hands back what the chunk puts on its global", async (t) => {
  const api = {};
  const tags: { src: string; onload: () => void }[] = [];
  t.after(() => void delete (globalThis as Record<string, unknown>)[FINDER_GLOBAL]);
  const doc = { head: { append: (tag: (typeof tags)[number]) => void tags.push(tag) }, createElement: () => ({}) };
  let ready_count = 0;
  const loader = create_finder_loader(doc as never, () => void ready_count++);
  assert.deepEqual(loader.read(",, "), { ready: false, failed: false });
  assert.equal(tags[0]!.src, FINDER_FILE);
  (globalThis as Record<string, unknown>)[FINDER_GLOBAL] = api;
  tags[0]!.onload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ready_count, 1);
  assert.deepEqual(loader.read(",, "), { ready: true, api });
});

const FINDER: CommandMeta = { id: "open.anything", name: "anything", label: "Find anything", intent: "Find a page.", params: [{ name: "query", type: "string", rest: true, main: true, values: { from: "anything" } }] };
const LIVE = { read: () => ({ loading: true as const }) };
const RANKED = { read: () => ({ ready: false as const }) };

// The completer reads the finder by the text of the line, so a refresh after the arrival completes the current text.
function completer(finder: FinderSource) {
  return create_completer(create_word_lookup([FINDER], {}), [FINDER], {}, { search_engines: [], containers: [] }, "normal", LIVE as never, [], RANKED as never, [], undefined, undefined, finder);
}

test("the finder list is loading until the chunk lands, then asks again with the current text", () => {
  const asked: string[] = [];
  const complete = completer((text) => (asked.push(text), { ready: false, failed: false }));
  const first = complete("anything ", 9);
  assert.deepEqual([first.loading, first.listing, first.rows.length], [true, true, 0]);
  complete("anything ab", 11);
  assert.deepEqual(asked, ["anything ", "anything ab"]);
});

test("a failed finder load lists nothing and is not loading", () => {
  const result = completer(() => ({ ready: false, failed: true }))("anything x", 10);
  assert.deepEqual([result.loading, result.rows.length], [undefined, 0]);
});

test("the rank, engine and tab reads start while the finder chunk is still loading", () => {
  const reads: string[] = [];
  const live = {
    read: (kind: string) => (reads.push(`live:${kind}`), { loading: true as const }),
    read_all_tabs: () => (reads.push("tabs"), [{ id: 1, url: "https://example.com/", active: true }]),
  };
  const ranked = { read: () => (reads.push("rank"), { ready: false as const }) };
  const complete = create_completer(create_word_lookup([FINDER], {}), [FINDER], {}, { search_engines: [], containers: [] }, "normal", live as never, [], ranked as never, [], undefined, undefined, () => ({ ready: false, failed: false }));
  const result = complete("anything ab", 11);
  assert.equal(result.loading, true);
  assert.deepEqual(reads.sort(), ["live:engines", "rank", "tabs"]);
});
