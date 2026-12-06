import assert from "node:assert/strict";
import { test } from "node:test";
import { create_finder_loader } from "../../src/cmdline/finder_loader.ts";
import { FINDER_FILE, FINDER_GLOBAL } from "../../src/cmdline/finder_types.ts";
import type { CommandMeta } from "../../src/shared/command.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import type { FinderSource } from "../../src/shared/completion/sources.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";

const API = { anything_ranked: () => [] };

// A stand-in document whose script tags settle when the test says so. `settle` answers the oldest open tag.
function setup(t: { after: (fn: () => void) => void }) {
  const tags: { src: string; onload: () => void; onerror: () => void }[] = [];
  let ready_count = 0;
  t.after(() => void delete (globalThis as Record<string, unknown>)[FINDER_GLOBAL]);
  const doc = { head: { append: (tag: (typeof tags)[number]) => void tags.push(tag) }, createElement: () => ({}) };
  const loader = create_finder_loader(doc as never, () => void ready_count++);
  const settle = async (loads: boolean) => {
    const tag = tags.shift()!;
    if (loads) {
      (globalThis as Record<string, unknown>)[FINDER_GLOBAL] = API;
      tag.onload();
    } else tag.onerror();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { tags, loader, settle, ready: () => ready_count };
}

test("the first read starts the load, a second read while it loads does not, and the landed ranking is kept", async (t) => {
  const { tags, loader, settle, ready } = setup(t);
  assert.deepEqual(loader.read(",, "), { ready: false, failed: false });
  assert.deepEqual(loader.read(",, a"), { ready: false, failed: false });
  assert.deepEqual([tags.length, tags[0]!.src], [1, FINDER_FILE]);
  await settle(true);
  assert.equal(ready(), 1);
  assert.deepEqual(loader.read(",, a"), { ready: true, api: API });
  assert.equal(tags.length, 0, "loaded once");
});

test("a failed load refreshes once, does not retry for the same text, and a later text loads again", async (t) => {
  const { tags, loader, settle, ready } = setup(t);
  loader.read(",, ");
  await settle(false);
  assert.equal(ready(), 1);
  assert.deepEqual(loader.read(",, "), { ready: false, failed: true });
  assert.equal(tags.length, 0);
  assert.deepEqual(loader.read(",, a"), { ready: false, failed: false });
  assert.equal(tags.length, 1, "a typed key tries again");
  await settle(true);
  assert.deepEqual(loader.read(",, a"), { ready: true, api: API });
});

test("a line that closes while the chunk loads is not refreshed when it lands", async (t) => {
  const { loader, settle, ready } = setup(t);
  loader.read(",, ");
  loader.close();
  await settle(true);
  assert.equal(ready(), 0);
});

test("a chunk that loads without its global is a failed load, not a loop of new tags", async (t) => {
  const { tags, loader, ready } = setup(t);
  loader.read(",, ");
  tags.shift()!.onload();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(ready(), 1);
  assert.deepEqual(loader.read(",, "), { ready: false, failed: true });
  assert.equal(tags.length, 0);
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
