// The register store of the background, reached by message: a read never sees a value older than the last write, and every register keeps its kind, in any frame.

import assert from "node:assert/strict";
import { test } from "node:test";

type Stored = { text: string; linewise: boolean; block?: number } | { id: string }[];
const sent: { type: string; text?: string; linewise?: boolean; block?: number }[] = [];
const releases: (() => void)[] = [];
const stored = new Map<string, Stored>();
const page = { activeElement: null as { isContentEditable?: boolean; localName?: string; shadowRoot?: { activeElement: { isContentEditable: boolean; localName?: string } } } | null };
Object.assign(globalThis, {
  document: page,
  browser: {
    runtime: {
      sendMessage: (message: { type: string; name: string; text?: string; linewise?: boolean; block?: number }) => {
        sent.push(message);
        if (message.type === "register_read") return Promise.resolve(stored.get(message.name || '"'));
        // The write takes effect when the store answers, as the real one does.
        return new Promise((resolve) => releases.push(() => (stored.set(message.name || '"', { text: message.text!, linewise: message.linewise === true, ...(message.block !== undefined && { block: message.block }) }), resolve(undefined))));
      },
    },
  },
});
// A write goes out after the one before it, so it is sent a turn after the call.
const flush = () => new Promise((resolve) => setTimeout(resolve));
const release = async () => (await flush(), releases.shift()!());
const { read_stored, write_stored } = await import("../../src/content/vim/registers.ts");

test("a read right after a write waits for the write, so yyp puts the new text", async () => {
  stored.set('"', { text: "old", linewise: false });
  write_stored([{ name: '"', register: { text: "one", linewise: true } }]);
  const read = read_stored('"');
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(sent.map((message) => message.type), ["register_yank"], "the read is not sent before the write is answered");
  await release();
  assert.deepEqual(await read, { text: "one", linewise: true });
  assert.deepEqual(sent.map((message) => message.type), ["register_yank", "register_read"]);
});

test("a yank sends its kind with the text, so a charwise register that ends in a line break stays charwise", async () => {
  sent.length = 0;
  write_stored([{ name: '"', register: { text: "ab\n", linewise: false } }, { name: "a", register: { text: "ab\n", linewise: false } }]);
  await release();
  assert.deepEqual(sent, [{ type: "register_yank", name: "a", text: "ab\n", linewise: false }]);
  assert.deepEqual(await read_stored("a"), { text: "ab\n", linewise: false });
  write_stored([{ name: '"', register: { text: "ab", linewise: true } }]);
  await release();
  assert.deepEqual(await read_stored('"'), { text: "ab", linewise: true });
});

test("a frame that did not write the register reads the kind the store holds", async () => {
  stored.set("b", { text: "ab\n", linewise: false });
  stored.set("c", { text: "ab", linewise: true });
  stored.set("e", { text: "", linewise: true });
  assert.deepEqual(await read_stored("b"), { text: "ab\n", linewise: false });
  assert.deepEqual(await read_stored("c"), { text: "ab", linewise: true });
  assert.deepEqual(await read_stored("e"), { text: "", linewise: true }, "an empty line is text");
});

test("an empty register and a macro read as nothing", async () => {
  stored.set("d", { text: "", linewise: false });
  stored.set("m", [{ id: "tab.next" }]);
  assert.equal(await read_stored("d"), undefined);
  assert.equal(await read_stored("m"), undefined);
  assert.equal(await read_stored("z"), undefined);
});

test("the placeholder of an inline in a contenteditable box is not yanked, and a real U+FFFC in a text field is", async () => {
  const yank = async (text: string) => {
    sent.length = 0;
    write_stored([{ name: '"', register: { text, linewise: false } }]);
    await release();
    return sent[0]!.text;
  };
  page.activeElement = { isContentEditable: true };
  assert.equal(await yank("a\ufffcb"), "ab");
  page.activeElement = { isContentEditable: false };
  assert.equal(await yank("a\ufffcb"), "a\ufffcb");
});

test("the placeholder is dropped when the contenteditable box sits inside a shadow root", async () => {
  page.activeElement = { shadowRoot: { activeElement: { isContentEditable: true } } };
  sent.length = 0;
  write_stored([{ name: '"', register: { text: "a\ufffcb", linewise: false } }]);
  await release();
  assert.equal(sent[0]!.text, "ab");
  page.activeElement = { isContentEditable: false };
});

test("a text field inside a contenteditable host keeps a real U+FFFC, though Firefox reports it contenteditable", async () => {
  for (const localName of ["input", "textarea"]) {
    page.activeElement = { shadowRoot: { activeElement: { isContentEditable: true, localName } } };
    sent.length = 0;
    write_stored([{ name: '"', register: { text: "a\ufffcb", linewise: false } }]);
    await release();
    assert.equal(sent[0]!.text, "a\ufffcb");
  }
  page.activeElement = { isContentEditable: false };
});

test("a block yank in a contenteditable box keeps the column of a chip as a space", async () => {
  page.activeElement = { isContentEditable: true };
  sent.length = 0;
  write_stored([{ name: '"', register: { text: "\ufffcb\nxy", linewise: false, block: 2 } }]);
  await release();
  assert.equal(sent[0]!.text, " b\nxy");
  page.activeElement = { isContentEditable: false };
});

test("a block yank sends its width, and a read gives it back to any frame", async () => {
  sent.length = 0;
  write_stored([{ name: '"', register: { text: "ab\ncd", linewise: false, block: 2 } }, { name: "a", register: { text: "ab\ncd", linewise: false, block: 2 } }]);
  await release();
  assert.deepEqual(sent, [{ type: "register_yank", name: "a", text: "ab\ncd", linewise: false, block: 2 }]);
  assert.deepEqual(await read_stored("a"), { text: "ab\ncd", linewise: false, block: 2 });
  sent.length = 0;
  write_stored([{ name: '"', register: { text: "x", linewise: false } }]);
  await release();
  assert.equal("block" in sent[0]!, false, "a plain yank sends no width");
});

test("a yank into + names it in the message, so the store writes the clipboard, and a read of + is the store's", async () => {
  sent.length = 0;
  write_stored([{ name: '"', register: { text: "ab\ncd", linewise: false, block: 2 } }, { name: "+", register: { text: "ab\ncd", linewise: false, block: 2 } }]);
  await release();
  assert.deepEqual(sent, [{ type: "register_yank", name: "+", text: "ab\ncd", linewise: false, block: 2 }]);
});

test("two quick writes reach the store in the order they were made, the second only after the first was answered", async () => {
  sent.length = 0;
  write_stored([{ name: '"', register: { text: "first", linewise: false } }, { name: "+", register: { text: "first", linewise: false } }]);
  write_stored([{ name: '"', register: { text: "second", linewise: true } }, { name: "+", register: { text: "second", linewise: true } }]);
  await flush();
  assert.deepEqual(sent.map(({ text }) => text), ["first"]);
  releases.shift()!();
  await flush();
  assert.deepEqual(sent.map(({ text }) => text), ["first", "second"]);
  releases.shift()!();
  assert.deepEqual(await read_stored("+"), { text: "second", linewise: true });
});
