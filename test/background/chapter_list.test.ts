import assert from "node:assert/strict";
import { test } from "node:test";
import { ask_chapters } from "../../src/background/chapter_list.ts";

test("the bundle loads first, then the tab answers with its chapters", async () => {
  const calls: string[] = [];
  const chapters = await ask_chapters(
    { load_bundle: async (id) => void calls.push(`load ${id}`), ask: async (id) => (calls.push(`ask ${id}`), [{ title: "Intro", start: 0 }, { title: "Deep dive", start: 3725 }]) },
    7,
  );
  assert.deepEqual(calls, ["load 7", "ask 7"]);
  assert.deepEqual(chapters, [{ name: "Intro", description: "0:00" }, { name: "Deep dive", description: "1:02:05" }]);
});

test("a page that refuses the bundle (the load resolves not ok and the ask finds no receiver), answers nothing or lists nothing gives one dim row that says so", async () => {
  const none = [{ name: "This video has no chapters", description: "", muted: true }];
  assert.deepEqual(await ask_chapters({ load_bundle: async () => ({ ok: false }), ask: () => Promise.reject(new Error("no receiver")) }, 1), none);
  assert.deepEqual(await ask_chapters({ load_bundle: async () => undefined, ask: async () => undefined }, 1), none);
  assert.deepEqual(await ask_chapters({ load_bundle: async () => undefined, ask: async () => [] }, 1), none);
});
