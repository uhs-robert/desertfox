// The clipboard registers `+` and `*` in the store: the kind that survives a trip through the clipboard, the alias, and a clipboard owner that is slow or never answers.

import assert from "node:assert/strict";
import { test } from "node:test";
import { answer_register_request, create_register_store } from "../../src/background/register_store.ts";
import type { RegisterArea } from "../../src/background/register_store.ts";
import { CLIPBOARD_REGISTER_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { charwise } from "../../src/shared/register_names.ts";
import { NORMAL } from "../support/text_origins.ts";

const WEB_PRIVATE = { ...{ url: "https://example.org/", frameId: 0 }, tab: { url: "https://example.org/", incognito: true } };

const WEB = { url: "https://example.org/", frameId: 0, tab: { url: "https://example.org/", incognito: false } };
const OWN_BASE = "moz-extension://own/";

function make_browser(options: { limit_ms?: number } = {}) {
  const values = new Map<string, unknown>();
  const area = {
    get: async (keys?: string | string[] | null) => {
      const wanted = keys === null || keys === undefined ? [...values.keys()] : typeof keys === "string" ? [keys] : keys;
      return Object.fromEntries(wanted.filter((key) => values.has(key)).map((key) => [key, structuredClone(values.get(key))]));
    },
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => values.delete(key)),
  } as unknown as RegisterArea;
  const clipboard = {
    text: "",
    // Each call waits for its gate, so a test decides when the owner answers. A gate that is never opened is an owner that never answers.
    read_gate: undefined as Promise<void> | undefined,
    write_gate: undefined as Promise<void> | undefined,
    reads: 0,
    writes: [] as string[],
  };
  const store = create_register_store({
    local: () => area,
    session: () => area,
    clipboard: {
      read: async () => {
        clipboard.reads += 1;
        await clipboard.read_gate;
        return clipboard.text;
      },
      write: async (text) => {
        await clipboard.write_gate;
        clipboard.writes.push(text);
        clipboard.text = text;
      },
    },
    ...(options.limit_ms !== undefined && { clipboard_limit_ms: options.limit_ms }),
  });
  return { store, clipboard, values };
}

const yank = (store: ReturnType<typeof make_browser>["store"], name: string, text: string, kind: { linewise?: boolean; block?: number } = {}) => answer_register_request(store, { type: "register_yank", name, text, linewise: kind.linewise === true, ...(kind.block !== undefined && { block: kind.block }) }, WEB, OWN_BASE);

test("a yank into + writes the clipboard and the unnamed register, and + reads back the kind it wrote", async () => {
  const { store, clipboard } = make_browser();
  assert.deepEqual(await yank(store, "+", "two\nlines", { linewise: true }), { ok: true });
  assert.equal(clipboard.text, "two\nlines\n", "whole lines end in a line break");
  assert.deepEqual(await store.read("+", false), { text: "two\nlines", linewise: true });
  assert.deepEqual(await store.read('"', false), { text: "two\nlines", linewise: true });
  await yank(store, "+", "ab\ncd", { block: 2 });
  assert.equal(clipboard.text, "ab\ncd");
  assert.deepEqual(await store.read("+", false), { text: "ab\ncd", linewise: false, block: 2 });
  await yank(store, "+", "word\n");
  assert.deepEqual(await store.read("+", false), charwise("word\n"), "a charwise register that ends in a line break comes back as one");
});

test("a clipboard another program changed reads by its line break alone, even when the old record was a block", async () => {
  const { store, clipboard } = make_browser();
  await yank(store, "+", "ab\ncd", { block: 2 });
  clipboard.text = "ab\ncd\n";
  assert.deepEqual(await store.read("+", false), { text: "ab\ncd", linewise: true });
  clipboard.text = "ab\ncd";
  assert.deepEqual(await store.read("+", false), { text: "ab\ncd", linewise: false, block: 2 }, "the same text again is the same register");
  clipboard.text = "other";
  assert.deepEqual(await store.read("+", false), charwise("other"));
});

test("the black hole writes neither the clipboard nor the unnamed register", async () => {
  const { store, clipboard } = make_browser();
  await yank(store, "_", "gone");
  assert.deepEqual([clipboard.writes, await store.read('"', false)], [[], undefined]);
});

test("* is the clipboard register on every platform: it reads, writes and yanks as +", async () => {
  const { store, clipboard } = make_browser();
  await yank(store, "*", "starred", { linewise: true });
  assert.equal(clipboard.text, "starred\n");
  assert.deepEqual(await store.read("*", false), { text: "starred", linewise: true });
  assert.deepEqual(await store.read("+", false), { text: "starred", linewise: true });
  await store.write("*", charwise("written"), NORMAL);
  assert.deepEqual([clipboard.text, await store.read("+", false)], ["written", charwise("written")]);
  assert.deepEqual(await answer_register_request(store, { type: "register_read", name: "*" }, WEB, OWN_BASE), charwise("written"));
});

test("a copy command that wrote the clipboard itself leaves it alone, and + then reads the text by its line break", async () => {
  const { store, clipboard } = make_browser();
  clipboard.text = "copied";
  await answer_register_request(store, { type: "register_yank", name: "+", text: "copied", linewise: false, written: true }, WEB, OWN_BASE);
  assert.deepEqual(clipboard.writes, []);
  assert.deepEqual(await store.read('"', false), charwise("copied"));
});

test("a clipboard owner that never answers a read fails the read at the limit, and the registers go on", async () => {
  const { store, clipboard } = make_browser({ limit_ms: 20 });
  clipboard.read_gate = new Promise(() => {});
  const started = Date.now();
  assert.equal(await answer_register_request(store, { type: "register_read", name: "+" }, WEB, OWN_BASE), undefined);
  assert.ok(Date.now() - started < 1000);
  await yank(store, "a", "after");
  assert.deepEqual(await store.read("a", false), charwise("after"));
  clipboard.read_gate = undefined;
  clipboard.text = "late";
  assert.deepEqual(await store.read("+", false), charwise("late"), "the next read asks again");
});

test("a clipboard owner that never answers a write refuses the yank at the limit, keeps the unnamed register and does not hold the next yank", async () => {
  const { store, clipboard } = make_browser({ limit_ms: 20 });
  clipboard.write_gate = new Promise(() => {});
  const answer = await yank(store, "+", "stuck");
  assert.deepEqual(answer, { ok: false, message: "The clipboard did not answer" });
  assert.deepEqual(await store.read('"', false), charwise("stuck"), "the text is not lost");
  await yank(store, "a", "next");
  assert.deepEqual(await store.read("a", false), charwise("next"));
});

test("a read waits for the writes before it, so it never sees the clipboard of one write and the kind of another", async () => {
  const { store, clipboard } = make_browser();
  let release: () => void = () => {};
  clipboard.write_gate = new Promise<void>((resolve) => void (release = resolve));
  const writing = yank(store, "+", "lines", { linewise: true });
  const reading = store.read("+", false);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(clipboard.reads, 0, "the read is not started while a write is on its way");
  release();
  await writing;
  assert.deepEqual(await reading, { text: "lines", linewise: true });
});

test("two yanks sent together land in the order they were sent, in the clipboard and in its record", async () => {
  const { store, clipboard, values } = make_browser();
  const answers = await Promise.all([yank(store, "+", "one\n", { linewise: false }), yank(store, "+", "two", { block: 1 }), yank(store, "+", "three", { linewise: true })]);
  assert.deepEqual(answers, [{ ok: true }, { ok: true }, { ok: true }]);
  assert.deepEqual(clipboard.writes, ["one\n", "two", "three\n"]);
  assert.deepEqual(values.get(CLIPBOARD_REGISTER_STORAGE_KEY), { text: "three", linewise: true });
  assert.deepEqual(await store.read("+", false), { text: "three", linewise: true });
});

test("a record that is not a register is ignored", async () => {
  const { store, clipboard, values } = make_browser();
  values.set(CLIPBOARD_REGISTER_STORAGE_KEY, { text: 5, linewise: "yes" });
  clipboard.text = "plain";
  assert.deepEqual(await store.read("+", false), charwise("plain"));
  values.set(CLIPBOARD_REGISTER_STORAGE_KEY, { text: "plain", linewise: false, block: -3 });
  assert.deepEqual(await store.read("+", false), charwise("plain"));
});

test("a plain yank, a named yank and a put from the unnamed or a named register never touch the clipboard", async () => {
  const { store, clipboard } = make_browser();
  await yank(store, "", "plain");
  await yank(store, "a", "named");
  await store.read('"', false);
  await store.read("a", false);
  assert.deepEqual([clipboard.writes, clipboard.reads], [[], 0]);
});

test("a sender that wrote the clipboard drops the record, so the same text copied later reads by its line break and no copy is kept", async () => {
  const { store, clipboard, values } = make_browser();
  await yank(store, "+", "ab\ncd", { block: 2 });
  clipboard.text = "ab\ncd";
  await answer_register_request(store, { type: "register_yank", name: "", text: "ab\ncd", linewise: false, written: true }, WEB, OWN_BASE);
  assert.equal(values.has(CLIPBOARD_REGISTER_STORAGE_KEY), false);
  assert.deepEqual(await store.read("+", false), charwise("ab\ncd"), "the block record is gone");
  await yank(store, "+", "one", { linewise: true });
  clipboard.text = "one";
  await store.yank("a", charwise("one"), NORMAL);
  assert.deepEqual(await store.read("+", false), charwise("one"), "a direct yank of a command that copied drops it too");
  const copied = "from a password manager";
  clipboard.text = copied;
  await answer_register_request(store, { type: "register_yank", name: "", text: copied, linewise: false, written: true }, WEB, OWN_BASE);
  assert.equal(values.has(CLIPBOARD_REGISTER_STORAGE_KEY), false, "the copied text is kept in no record");
  assert.equal(JSON.stringify([...values].filter(([key]) => key === CLIPBOARD_REGISTER_STORAGE_KEY)).includes(copied), false);
});

test("the record of a yank in a private window goes with the last private window, and a normal one stays", async () => {
  const { store, values } = make_browser();
  await answer_register_request(store, { type: "register_yank", name: "+", text: "secret" }, WEB_PRIVATE, OWN_BASE);
  assert.ok(values.has(CLIPBOARD_REGISTER_STORAGE_KEY));
  await store.clear_private_without_window(async () => true);
  assert.ok(values.has(CLIPBOARD_REGISTER_STORAGE_KEY), "a private window is still open");
  await store.clear_private_without_window(async () => false);
  assert.equal(values.has(CLIPBOARD_REGISTER_STORAGE_KEY), false);
  await yank(store, "+", "public", { linewise: true });
  await store.clear_private_without_window(async () => false);
  assert.deepEqual(await store.read("+", false), { text: "public", linewise: true });
});

test("a clipboard with CRLF line breaks reads with plain ones, and still matches the register it wrote", async () => {
  const { store, clipboard } = make_browser();
  clipboard.text = "a\r\nb\r\n";
  assert.deepEqual(await store.read("+", false), { text: "a\nb", linewise: true });
  await yank(store, "+", "ab\ncd", { block: 2 });
  clipboard.text = "ab\r\ncd";
  assert.deepEqual(await store.read("+", false), { text: "ab\ncd", linewise: false, block: 2 });
  clipboard.text = "x\ry";
  assert.deepEqual(await store.read("+", false), charwise("x\ny"));
});

test("the browser module's <C-r> register keys are the ones the page side takes", async () => {
  const { readFileSync } = await import("node:fs");
  const { REGISTER_KEY } = await import("../../src/shared/register_names.ts");
  const source = readFileSync(new URL("../../browser_module/sources/commands.js", import.meta.url), "utf8");
  const pattern = /const REGISTER_NAME = \/(.+)\/;/.exec(source)![1];
  assert.equal(pattern, REGISTER_KEY.source);
});
