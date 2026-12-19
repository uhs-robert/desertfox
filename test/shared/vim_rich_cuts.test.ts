// How an edit over many rows lands in a contenteditable host: which text it selects, what it types and how often it reads the host.

import assert from "node:assert/strict";
import { test } from "node:test";
import { initial_state, vim_key } from "../../src/shared/vim_edit/index.ts";
import { land_edit } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_rich_box, run_command } from "../../src/shared/vim_rich/box.ts";
import type { RichBox } from "../../src/shared/vim_rich/box.ts";

// An editor of one preformatted text node that lands each command, with a log of the text each one replaced and typed. `redraws` gives it a new node after each edit, as a framework does.
function text_editor(text: string, redraws = false) {
  let node = { nodeType: 3, data: text, length: Infinity };
  let reads = 0;
  let records: unknown[] = [];
  const log: string[] = [];
  const selection = {
    anchorNode: node,
    anchorOffset: 0,
    focusNode: node,
    focusOffset: 0,
    setBaseAndExtent: (anchorNode: typeof node, anchorOffset: number, focusNode: typeof node, focusOffset: number) => void Object.assign(selection, { anchorNode, anchorOffset, focusNode, focusOffset }),
  };
  const host = {
    nodeType: 1,
    localName: "div",
    get childNodes() {
      return [node];
    },
    contains: (found: unknown) => found === node || found === host,
    getAttribute: () => null,
    closest: () => null,
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
  const win = {
    MutationObserver: class {
      observe() {}
      takeRecords() {
        return records.splice(0);
      }
    },
    getSelection: () => selection,
    getComputedStyle: (element: unknown) => (element === host && reads++, { display: "block", whiteSpace: "pre-wrap" }),
    document: {
      execCommand: (command: string, _ui: boolean, typed = "") => {
        assert.equal(selection.anchorNode, node, "the selection is in a node that is gone");
        const insert = command === "insertParagraph" ? "\n" : typed;
        const { data } = node;
        log.push(`${JSON.stringify(data.slice(selection.anchorOffset, selection.focusOffset))} -> ${JSON.stringify(insert)}`);
        const at = selection.anchorOffset + insert.length;
        const next = data.slice(0, selection.anchorOffset) + insert + data.slice(selection.focusOffset);
        if (redraws) node = { nodeType: 3, data: next, length: Infinity };
        else node.data = next;
        records = [{}];
        selection.setBaseAndExtent(node, at, node, at);
        return true;
      },
    },
  } as unknown as Window & typeof globalThis;
  const box: RichBox = create_rich_box(win, host);
  return { box, log, reads: () => reads, run: (start: number, end: number, insert: string) => (box.setSelectionRange(start, end), run_command(win, host, box, insert ? "insertText" : "delete", insert)) };
}

type Row = { localName: string; text: { nodeType: 3; data: string; length: number }; chip?: boolean };

// An editor of one block for each row, each of one text, that lands a command as Firefox does: the text of the lower row merges into the upper one, and Enter in an empty list item leaves the list and adds no row.
function block_editor(rows: [tag: string, text: string, chip?: "chip"][], on_command: () => void = () => {}) {
  let reads = 0;
  let records: unknown[] = [];
  const log: string[] = [];
  const row_of = (localName: string, data: string, chip = false): Row => {
    const text = { nodeType: 3 as const, data, get length() { return text.data.length; } };
    const row = { nodeType: 1, localName, text, chip, parentNode: undefined as unknown, get childNodes() { return text.data ? [text] : [br]; } };
    const br = { nodeType: 1, localName: "br", parentNode: row };
    row.parentNode = host;
    return Object.assign(row, {
      contains: (found: unknown) => found === row || found === text || found === br,
      closest: (tags: string) => (tags.split(",").includes(localName) ? row : null),
      querySelector: () => (chip ? row : null),
    });
  };
  const held: Row[] = [];
  const holds = (row: Row, node: unknown): boolean => row === node || row.text === node;
  const host = { nodeType: 1, localName: "div", childNodes: held, contains: (node: unknown) => node === host || held.some((row) => holds(row, node)), querySelectorAll: () => held, closest: () => null } as unknown as HTMLElement;
  held.push(...rows.map(([tag, text, chip]) => row_of(tag, text, !!chip)));
  const selection = {
    anchorNode: held[0]!.text as unknown,
    anchorOffset: 0,
    focusNode: held[0]!.text as unknown,
    focusOffset: 0,
    setBaseAndExtent: (anchorNode: unknown, anchorOffset: number, focusNode: unknown, focusOffset: number) => void Object.assign(selection, { anchorNode, anchorOffset, focusNode, focusOffset }),
  };
  const win = {
    MutationObserver: class {
      observe() {}
      takeRecords() {
        return records.splice(0);
      }
    },
    getSelection: () => selection,
    getComputedStyle: (element: unknown) => (element === host && reads++, { display: "block", whiteSpace: "pre-wrap" }),
    document: {
      createRange: () => {
        let [row, at] = [0, 0];
        const row_at = (node: unknown): number => held.findIndex((candidate) => holds(candidate, node));
        return { setStart: (node: unknown, offset: number) => ([row, at] = [row_at(node), offset]), comparePoint: (node: unknown, offset: number) => row_at(node) - row || offset - at };
      },
      execCommand: (command: string, _ui: boolean, typed = "") => {
        const [first, last] = [selection.anchorNode, selection.focusNode].map((node) => held.findIndex((row) => holds(row, node))) as [number, number];
        const [upper, lower] = [held[first]!, held[last]!];
        const [head, tail] = [upper.text.data.slice(0, selection.anchorOffset), lower.text.data.slice(selection.focusOffset)];
        on_command();
        log.push(typed ? `${command} ${typed}` : command);
        records = [{}];
        held.splice(first + 1, last - first);
        upper.text.data = head + typed + tail;
        let caret = upper;
        if (command === "insertParagraph") {
          if (upper.localName === "li" && !upper.text.data) held[first] = caret = row_of("div", "");
          else {
            upper.text.data = head;
            held.splice(first + 1, 0, (caret = row_of(upper.localName, tail)));
          }
        }
        const at = command === "insertParagraph" ? 0 : head.length + typed.length;
        selection.setBaseAndExtent(caret.text, at, caret.text, at);
        return true;
      },
    },
  } as unknown as Window & typeof globalThis;
  const box: RichBox = create_rich_box(win, host);
  return { box, win, host, log, reads: () => reads, tags: () => held.map((row) => row.localName), run: (start: number, end: number, insert: string) => (box.setSelectionRange(start, end), run_command(win, host, box, insert ? "insertText" : "delete", insert)) };
}

// The engine's edit for the keys on a text, landed in the editor.
function land_keys(text: string, keys: string, redraws = false, editor: Pick<ReturnType<typeof text_editor>, "box" | "log" | "reads" | "run"> = text_editor(text, redraws)) {
  let state = initial_state();
  let [caret, anchor] = [0, 0];
  for (const key of keys) {
    const result = vim_key(state, key, { text, caret, anchor });
    ({ state, caret, anchor } = result);
    if (!result.edit) continue;
    const { start, end, insert } = result.edit;
    assert.equal(editor.run(start, end, insert), true);
    assert.equal(editor.box.value, text.slice(0, start) + insert + text.slice(end));
  }
  return editor;
}

test("J replaces only the line break and the indent, so an image and a link on both rows stay", () => {
  const { box, log } = land_keys("a\ufffc link\n  b \ufffc link", "J");
  assert.equal(box.value, "a\ufffc link b \ufffc link");
  assert.deepEqual(log, ['"\\n  " -> " "']);
});

test("4J makes one edit for each run of line breaks, last row first", () => {
  const { box, log } = land_keys("a\ufffc\n\n  b\n)c", "4J");
  assert.equal(box.value, "a\ufffc b)c");
  assert.deepEqual(log, ['"\\n" -> ""', '"\\n\\n  " -> " "']);
});

test("a case change goes around an image in the row and never types its placeholder", () => {
  const { box, log } = land_keys("ab\ufffccd\n\ufffcef", "Vj~");
  assert.equal(box.value, "AB\ufffcCD\n\ufffcEF");
  assert.deepEqual(log, ['"ef" -> "EF"', '"cd" -> "CD"', '"ab" -> "AB"']);
});

test("a block put that adds rows goes around an image in the rows it touches", () => {
  const editor = text_editor("a\ufffcb\nc");
  assert.equal(editor.run(0, 5, "aX\ufffcb\ncY\n Z"), true);
  assert.equal(editor.box.value, "aX\ufffcb\ncY\n Z");
  assert.ok(editor.log.every((entry) => !entry.includes("\ufffc")), editor.log.join());
});

test("no edit types a placeholder, even one that cannot keep it", () => {
  const editor = text_editor("a\ufffcb");
  editor.run(0, 3, "x\ufffcy\ufffc\nz");
  assert.ok(!editor.box.value.includes("\ufffc"), editor.box.value);
});

const ROWS = Array.from({ length: 80 }, (_, row) => `row ${row}`);

test("a case change and a join over many rows read the host once before the edit and once after it", () => {
  const changed = land_keys(ROWS.join("\n"), "VG~");
  const joined = land_keys(ROWS.join("\n"), "VGJ", false, block_editor(ROWS.map((text) => ["p", text])));
  for (const editor of [changed, joined]) {
    assert.ok(editor.log.length >= 79, `${editor.log.length} edits`);
    assert.ok(editor.reads() <= 2, `${editor.reads()} reads`);
  }
});

test("a join that would block the app for seconds stops after its first rows, with the reason", (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const join_all = (rows: number, ms: number) => {
    const texts = Array.from({ length: rows }, (_, row) => `row ${row}`);
    const { box, log, run } = block_editor(texts.map((text) => ["p", text]), () => (now += ms));
    return { landed: run(0, box.value.length, texts.join(" ")), joins: log.length, why: box.refusal_ };
  };
  assert.deepEqual(join_all(200, 20), { landed: false, joins: 26, why: "The selection is too large" });
  assert.deepEqual(join_all(200, 5), { landed: true, joins: 199, why: "" });
  assert.deepEqual(join_all(3, 200), { landed: true, joins: 2, why: "" }, "a slow machine still joins a few rows");
});

test("one slow first join does not make an ordinary 10J or 20J give up", (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  for (const rows of [10, 20]) {
    const texts = Array.from({ length: rows }, (_, row) => `row ${row}`);
    let first = true;
    const { box, run } = block_editor(texts.map((text) => ["p", text]), () => ((now += first ? 170 : 2), (first = false)));
    assert.equal(run(0, box.value.length, texts.join(" ")), true, `${rows} rows`);
    assert.equal(box.refusal_, "");
    assert.equal(box.value, texts.join(" "));
  }
});

test("with accept_changed a join that gives up is refused with the reason, not taken as the editor's own result", (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  const texts = Array.from({ length: 200 }, (_, row) => `row ${row}`);
  const { box, win, host } = block_editor(texts.map((text) => ["p", text]), () => (now += 20));
  const exec = (command: "insertText" | "delete" | "undo" | "redo", text?: string) => run_command(win, host, box, command, text);
  const landing = land_edit(box, { start: 0, end: box.value.length, insert: texts.join(" ") }, exec, true);
  assert.deepEqual(landing, { ok: false, why: "refused", message: "The selection is too large" });
});

test("a join that Firefox would cut short is refused before its first edit, with the reason", () => {
  const { box, log, run } = block_editor([["p", "one"], ["p", "two"], ["h2", "three", "chip"]]);
  assert.equal(run(0, 13, "one two three"), false);
  assert.deepEqual(log, []);
  assert.equal(box.refusal_, "Cannot join these rows");
});

test("a new row in an empty list item stays in the list, and its guard is gone", () => {
  for (const [name, insert, text] of [["o and O", "\n", "one\n\n\ntwo"], ["p", "\nrow", "one\n\nrow\ntwo"], ["p of rows with an empty one", "\na\n\nb", "one\n\na\n\nb\ntwo"]] as const) {
    const { box, tags, run } = block_editor([["li", "one"], ["li", ""], ["li", "two"]]);
    assert.equal(run(4, 4, insert), true);
    assert.equal(box.value, text, name);
    assert.ok(tags().every((tag) => tag === "li"), `${name}: ${tags().join()}`);
  }
  const { box, log, run } = block_editor([["li", "one"], ["li", "two"]]);
  assert.equal(run(3, 3, "\n"), true);
  assert.equal(box.value, "one\n\ntwo");
  assert.deepEqual(log, ["insertParagraph"], "a row with text needs no guard");
});

test("an editor that draws its nodes again after each edit still lands every row", () => {
  assert.equal(land_keys("ab\ncd\nef", "VG~", true).box.value, "AB\nCD\nEF");
  assert.equal(land_keys("ab\ncd\n ef", "3J", true).box.value, "ab cd ef");
});
