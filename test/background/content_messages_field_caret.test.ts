// The sheet that hides the browser's caret in a field where vim mode draws its own (`field_caret`). A frame can ask to hide and show it again before the first sheet call lands, and the browser can answer those calls in either order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { content_handlers } from "../../src/background/content_messages.ts";
import type { ContentDeps } from "../../src/background/content_messages.ts";

// Sheet calls the test answers by hand, newest first, as a browser that lands a later call before an earlier one.
const pending: { kind: string; frame_id: number; land: () => void }[] = [];
const sheets = new Map<number, number>();
const sheet_call = (kind: "insertCSS" | "removeCSS") => (_tab_id: number, details: { frameId: number }) =>
  new Promise<void>((resolve) => {
    const frame_id = details.frameId;
    pending.push({ kind, frame_id, land: () => (sheets.set(frame_id, kind === "insertCSS" ? (sheets.get(frame_id) ?? 0) + 1 : 0), resolve()) });
  });
Object.assign(globalThis, { browser: { tabs: { insertCSS: sheet_call("insertCSS"), removeCSS: sheet_call("removeCSS") } } });

const handlers = content_handlers({} as unknown as ContentDeps);
const ask = (frame_id: number, hidden: boolean) => handlers.field_caret.run({ type: "field_caret", hidden } as never, { tab_id: 1, frame_id } as never) as Promise<void>;
const settle = () => new Promise((resolve) => setTimeout(resolve));

async function land_newest_first(): Promise<string[]> {
  const landed: string[] = [];
  while (pending.length) {
    const call = pending.pop()!;
    landed.push(call.kind);
    call.land();
    await settle();
  }
  return landed;
}

test("a show asked while the hide is in flight lands after it, so the caret is not left hidden", async () => {
  const runs = [ask(0, true), ask(0, false)];
  assert.equal(pending.length, 1, "the remove waits for the insert");
  assert.deepEqual(await land_newest_first(), ["insertCSS", "removeCSS"]);
  await Promise.all(runs);
  assert.equal(sheets.get(0), 0);
});

test("a hide, a show and a hide in flight together insert the sheet once", async () => {
  const runs = [ask(2, true), ask(2, false), ask(2, true)];
  assert.deepEqual(await land_newest_first(), ["insertCSS"], "the frame wants the sheet it already got");
  await Promise.all(runs);
  assert.equal(sheets.get(2), 1);
  const show = ask(2, false);
  assert.deepEqual(await land_newest_first(), ["removeCSS"], "a later ask applies again");
  await show;
  assert.equal(sheets.get(2), 0);
});

test("each frame has its own order, so one frame's calls do not wait for another's", async () => {
  const runs = [ask(3, true), ask(4, true)];
  assert.equal(pending.length, 2);
  await land_newest_first();
  await Promise.all(runs);
  assert.deepEqual([sheets.get(3), sheets.get(4)], [1, 1]);
});
