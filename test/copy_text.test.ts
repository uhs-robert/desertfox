import assert from "node:assert/strict";
import { test } from "node:test";
import { copy_text, copy_yank, yank_text } from "../src/shared/copy/copy_text.ts";

test("copy_text answers true once the clipboard took the text", async () => {
  const written: string[] = [];
  assert.equal(await copy_text({ writeText: async (text) => void written.push(text) }, "abc"), true);
  assert.deepEqual(written, ["abc"]);
});

test("copy_text answers false when the write is refused or there is no clipboard", async () => {
  assert.equal(await copy_text({ writeText: () => Promise.reject(new Error("denied")) }, "abc"), false);
  assert.equal(await copy_text(undefined, "abc"), false);
});

function with_background(answer: unknown) {
  const sent: unknown[] = [];
  Object.defineProperty(globalThis, "browser", { value: { runtime: { sendMessage: async (message: unknown) => (sent.push(message), answer) } }, configurable: true });
  return sent;
}

test("copy_yank copies to the clipboard, then asks the background to fill the registers", async () => {
  const written: string[] = [];
  const sent = with_background({ ok: true });
  const clipboard = { writeText: async (text: string) => void written.push(text) };
  assert.deepEqual(await copy_yank(clipboard, "abc", "a"), { ok: true });
  assert.deepEqual(await copy_yank(clipboard, "def", undefined), { ok: true });
  assert.deepEqual(written, ["abc", "def"]);
  assert.deepEqual(sent, [
    { type: "register_yank", name: "a", text: "abc", linewise: false, written: true },
    { type: "register_yank", name: "", text: "def", linewise: false, written: true },
  ]);
});

test("a yank of whole lines keeps the clipboard text and stores lines without the last line break", async () => {
  const written: string[] = [];
  const sent = with_background({ ok: true });
  const clipboard = { writeText: async (text: string) => void written.push(text) };
  await yank_text(clipboard, "one\ntwo\n", "a", { is_same_session_: () => false, toast: () => {}, leave_visual_: () => {} }, true);
  await yank_text(clipboard, "three", undefined, { is_same_session_: () => false, toast: () => {}, leave_visual_: () => {} }, true);
  assert.deepEqual(written, ["one\ntwo\n", "three"]);
  assert.deepEqual(sent, [
    { type: "register_yank", name: "a", text: "one\ntwo", linewise: true, written: true },
    { type: "register_yank", name: "", text: "three", linewise: true, written: true },
  ]);
});

test("copy_yank to the black hole copies and stores nothing, and says it dropped the text", async () => {
  const written: string[] = [];
  const sent = with_background({ ok: true });
  assert.deepEqual(await copy_yank({ writeText: async (text) => void written.push(text) }, "abc", "_"), { ok: true, dropped: true });
  assert.deepEqual([written, sent], [[], []]);
});

test("yank_text to the black hole shows no toast and still leaves visual mode", async () => {
  with_background({ ok: true });
  const done: string[] = [];
  const outcome = await yank_text({ writeText: async () => {} }, "abc", "_", { is_same_session_: () => true, toast: (message) => done.push(message), leave_visual_: () => done.push("leave") });
  assert.deepEqual([outcome, done], [{ ok: true }, ["leave"]]);
});

test("the registers fill when the clipboard refuses, and the answer is still the refusal", async () => {
  const sent = with_background({ ok: true });
  assert.deepEqual(await copy_yank({ writeText: () => Promise.reject(new Error("denied")) }, "abc", "a"), { ok: false, message: "Could not copy to the clipboard" });
  assert.equal(sent.length, 1);
});

test("copy_yank answers a refused register write, or no answer, as failed", async () => {
  const clipboard = { writeText: async () => {} };
  with_background({ ok: false, message: "Register a holds a macro, so text cannot join it" });
  assert.deepEqual(await copy_yank(clipboard, "abc", "A"), { ok: false, message: "Register a holds a macro, so text cannot join it" });
  with_background(undefined);
  assert.deepEqual(await copy_yank(clipboard, "abc", "a"), { ok: false, message: "DesertFox background did not answer" });
  with_background({ ok: true });
  assert.deepEqual(await copy_yank(undefined, "abc", "a"), { ok: false, message: "Could not copy to the clipboard" });
});

test("yank_text leaves visual mode only while the session that started the copy is current", async () => {
  with_background({ ok: true });
  const clipboard = { writeText: async () => {} };
  for (const same of [true, false]) {
    const done: string[] = [];
    await yank_text(clipboard, "abc", undefined, { is_same_session_: () => same, toast: (message) => done.push(message), leave_visual_: () => done.push("leave") });
    assert.deepEqual(done, same ? ["Copied abc", "leave"] : ["Copied abc"]);
  }
});

test("yank_text keeps visual mode and answers failed, without a toast, when the copy fails", async () => {
  const done: string[] = [];
  const outcome = await yank_text(undefined, "abc", undefined, { is_same_session_: () => true, toast: (message) => done.push(message), leave_visual_: () => done.push("leave") });
  assert.deepEqual(outcome, { ok: false, message: "Could not copy to the clipboard" });
  assert.deepEqual(done, []);
});
