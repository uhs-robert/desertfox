// The register store of the background, reached by message: a read never sees a value older than the last write, and a charwise register that ends in a line break keeps its kind.

import assert from "node:assert/strict";
import { test } from "node:test";

const sent: { type: string; text?: string }[] = [];
const releases: (() => void)[] = [];
const stored = new Map<string, string>();
Object.assign(globalThis, {
  browser: {
    runtime: {
      sendMessage: (message: { type: string; name: string; text?: string }) => {
        sent.push(message);
        if (message.type === "register_read") return Promise.resolve(stored.get(message.name || '"'));
        // The write takes effect when the store answers, as the real one does.
        return new Promise((resolve) => releases.push(() => (stored.set(message.name || '"', message.text!), resolve(undefined))));
      },
    },
  },
});
const { read_stored, write_stored } = await import("../../src/content/vim/registers.ts");

test("a read right after a write waits for the write, so yyp puts the new text", async () => {
  stored.set('"', "old");
  write_stored([{ name: '"', register: { text: "one", linewise: true } }]);
  const read = read_stored('"');
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(sent.map((message) => message.type), ["register_yank"], "the read is not sent before the write is answered");
  releases.shift()!();
  assert.deepEqual(await read, { text: "one", linewise: true });
  assert.deepEqual(sent.map((message) => message.type), ["register_yank", "register_read"]);
});

test("a charwise register that ends in a line break reads back as charwise, and the stored text of lines as linewise", async () => {
  write_stored([{ name: '"', register: { text: "ab\n", linewise: false } }]);
  releases.shift()!();
  assert.deepEqual(await read_stored('"'), { text: "ab\n", linewise: false });
  write_stored([{ name: '"', register: { text: "ab", linewise: true } }]);
  releases.shift()!();
  assert.deepEqual(await read_stored('"'), { text: "ab", linewise: true });
  stored.set('"', "other\n");
  assert.deepEqual(await read_stored('"'), { text: "other", linewise: true });
});
