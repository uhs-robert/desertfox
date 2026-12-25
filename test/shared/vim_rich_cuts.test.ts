// How an edit over many rows lands in a contenteditable host: which text it selects, what it types and how often it reads the host.

import assert from "node:assert/strict";
import { test } from "node:test";
import { initial_state, vim_key } from "../../src/shared/vim_edit/index.ts";
import { land_edit } from "../../src/shared/vim_session/direct_adapter.ts";
import type { TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";
import { create_rich_box, run_command } from "../../src/shared/vim_rich/box.ts";
import type { SavedSession } from "../../src/shared/vim_session/session.ts";
import type { RichBox } from "../../src/shared/vim_rich/box.ts";

// An editor of one preformatted text node that lands each command, with a log of the text each one replaced and typed. `redraws` gives it a new node after each edit, as a framework does.
function text_editor(text: string, redraws = false, white_space = "pre-wrap") {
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
      at = 0;
      observe() {
        this.at = records.length;
      }
      disconnect() {}
      takeRecords() {
        const taken = records.slice(this.at);
        this.at = records.length;
        return taken;
      }
    },
    getSelection: () => selection,
    getComputedStyle: (element: unknown) => (element === host && reads++, { display: "block", whiteSpace: white_space }),
    // The host stands for the whole page, so the scroll to the caret has nothing to move.
    document: {
      documentElement: host,
      createRange: () => {
        let [start, end] = [0, 0];
        return { getClientRects: () => [{ left: 0, right: 0, top: 0, bottom: 0, width: 1 }], setStart: (_node: unknown, offset: number) => (start = offset), setEnd: (_node: unknown, offset: number) => (end = offset), toString: () => node.data.slice(start, end) };
      },
      execCommand: (command: string, _ui: boolean, typed = "") => {
        assert.equal(selection.anchorNode, node, "the selection is in a node that is gone");
        const insert = command === "insertParagraph" ? "\n" : typed;
        const { data } = node;
        log.push(`${JSON.stringify(data.slice(selection.anchorOffset, selection.focusOffset))} -> ${JSON.stringify(insert)}`);
        const at = selection.anchorOffset + insert.length;
        const next = data.slice(0, selection.anchorOffset) + insert + data.slice(selection.focusOffset);
        if (redraws) node = { nodeType: 3, data: next, length: Infinity };
        else node.data = next;
        records.push({});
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
      at = 0;
      observe() {
        this.at = records.length;
      }
      disconnect() {}
      takeRecords() {
        const taken = records.slice(this.at);
        this.at = records.length;
        return taken;
      }
    },
    getSelection: () => selection,
    getComputedStyle: (element: unknown) => (element === host && reads++, { display: "block", whiteSpace: "pre-wrap" }),
    document: {
      documentElement: host,
      createRange: () => {
        let [row, at] = [0, 0];
        const row_at = (node: unknown): number => held.findIndex((candidate) => holds(candidate, node));
        return { getClientRects: () => [{ left: 0, right: 0, top: 0, bottom: 0, width: 1 }], setStart: (node: unknown, offset: number) => ([row, at] = [row_at(node), offset]), comparePoint: (node: unknown, offset: number) => row_at(node) - row || offset - at };
      },
      execCommand: (command: string, _ui: boolean, typed = "") => {
        const [first, last] = [selection.anchorNode, selection.focusNode].map((node) => held.findIndex((row) => holds(row, node))) as [number, number];
        const [upper, lower] = [held[first]!, held[last]!];
        const [head, tail] = [upper.text.data.slice(0, selection.anchorOffset), lower.text.data.slice(selection.focusOffset)];
        on_command();
        log.push(typed ? `${command} ${typed}` : command);
        records.push({});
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

test("4J over rows of bare text is one edit and keeps the image above them", () => {
  const { box, log } = land_keys("a\ufffc\n\n  b\n)c", "4J");
  assert.equal(box.value, "a\ufffc b)c");
  assert.deepEqual(log, ['"\\n\\n  b\\n" -> " b"'], "one edit, as the row between holds only text");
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

type Leaf = { nodeType: number; localName?: string; data: string; parentNode: unknown; readonly nextSibling: unknown };

// An editor of one preformatted block of rows, as a mail editor has for a plain-text quote: a string is a text, "\n" a `<br>`, `[text]` a link and `![]` an image. It lands a command on the leaves it selects, keeps a step of undo for each, and answers true to a command that `cancels` drops, as Firefox does.
function quote_editor(parts: string[], cancels: (nth: number) => boolean = () => false, class_name = "") {
  let reads = 0;
  let edits = 0;
  let records: unknown[] = [];
  const log: string[] = [];
  const undo_stack: [Leaf[], string[]][] = [];
  const redo_stack: [Leaf[], string[]][] = [];
  let value_reads = 0;
  let merges_next = false;
  const host = { nodeType: 1, localName: "div", contains: (node: unknown) => node === host || kept.includes(node as Leaf), closest: (selector: string) => (class_name && selector.includes(class_name) ? host : null), get childNodes() { return tops(); } } as unknown as HTMLElement;
  // The child of the host that holds a leaf: the leaf, or the link around it.
  const top_of = (leaf: Leaf): unknown => (leaf.parentNode === host ? leaf : leaf.parentNode);
  const tops = () => [...new Set(kept.map(top_of))];
  const leaf_of = (part: string): Leaf => {
    const leaf: Leaf = { nodeType: 3, data: part, parentNode: host, get nextSibling() { return leaf.parentNode === host ? nexts.get(leaf) : null; } };
    if (part === "\n" || part === "![]") return Object.assign(leaf, { nodeType: 1, localName: part === "\n" ? "br" : "img", data: "", childNodes: [] });
    if (part.startsWith("[")) {
      leaf.data = part.slice(1, -1);
      leaf.parentNode = { nodeType: 1, localName: "a", childNodes: [leaf], get nextSibling() { return nexts.get(leaf.parentNode); } };
    }
    return leaf;
  };
  // Looked up once per change, since a scan for each sibling would make a long test slow.
  let nexts = new Map<unknown, unknown>();
  let kept: Leaf[] = parts.map(leaf_of);
  const link_siblings = () => { const all = tops(); nexts = new Map(all.map((top, at) => [top, all[at + 1] ?? null])); };
  link_siblings();
  const first = kept[0]!;
  const selection = { anchorNode: first, anchorOffset: 0, focusNode: first, focusOffset: 0, setBaseAndExtent: (anchorNode: Leaf, anchorOffset: number, focusNode: Leaf, focusOffset: number) => void Object.assign(selection, { anchorNode, anchorOffset, focusNode, focusOffset }) };
  const win = {
    MutationObserver: class { at = 0; observe() { this.at = records.length; } disconnect() {} takeRecords() { const taken = records.slice(this.at); this.at = records.length; return taken; } },
    KeyboardEvent: class extends Event { constructor(type: string) { super(type, { cancelable: true }); } },
    navigator: { platform: "Linux" },
    getSelection: () => selection,
    getComputedStyle: (element: { localName: string }) => ((element as unknown) === host && reads++, { display: element.localName === "div" ? "block" : "inline", whiteSpace: "pre-wrap" }),
    document: {
      documentElement: host,
      createRange: () => {
        let [from, start, to, end] = [first, 0, first, 0];
        const text = () => (from === to ? from.data.slice(start, end) : kept.slice(kept.indexOf(from), kept.indexOf(to) + 1).map((leaf) => (leaf === from ? leaf.data.slice(start) : leaf === to ? leaf.data.slice(0, end) : leaf.data)).join(""));
        return { getClientRects: () => [{ left: 0, right: 0, top: 0, bottom: 0, width: 1 }], setStart: (node: Leaf, offset: number) => ([from, start] = [node, offset]), setEnd: (node: Leaf, offset: number) => ([to, end] = [node, offset]), toString: text };
      },
      execCommand: (command: string, _ui: boolean, typed = "") => {
        records.push({});
        if (command === "undo" || command === "redo") {
          const [from, to] = command === "undo" ? [undo_stack, redo_stack] : [redo_stack, undo_stack];
          const step = from.pop();
          if (!step) return false;
          to.push([kept, kept.map(({ data }) => data)]);
          kept = step[0];
          step[1].forEach((data, at) => (kept[at]!.data = data));
          link_siblings();
          return true;
        }
        log.push(typed);
        if (cancels(edits++)) return true;
        redo_stack.length = 0;
        // An editor that merges the first edit into the typing before it, as ProseMirror does, gives it no step of its own.
        if (!merges_next) undo_stack.push([kept, kept.map(({ data }) => data)]);
        merges_next = false;
        // A point beside an image is in the host, and Firefox types there into a new text.
        const text_at = (node: unknown, offset: number): [Leaf, number] => {
          if (node !== host) return [node as Leaf, offset];
          const made = leaf_of("");
          const at = kept.findIndex((leaf) => top_of(leaf) === tops()[offset]);
          kept = at < 0 ? [...kept, made] : [...kept.slice(0, at), made, ...kept.slice(at)];
          return [made, 0];
        };
        // The end first, so the index of the start still fits.
        const [to, end] = text_at(selection.focusNode, selection.focusOffset);
        const [from, start] = text_at(selection.anchorNode, selection.anchorOffset);
        link_siblings();
        const tail = to.data.slice(end);
        if (from === to) from.data = from.data.slice(0, start) + typed + tail;
        else {
          const [first_gone, last] = [kept.indexOf(from) + 1, kept.indexOf(to)];
          from.data = from.data.slice(0, start) + typed;
          to.data = tail;
          kept = kept.filter((_, at) => at < first_gone || at >= last);
          link_siblings();
        }
        selection.setBaseAndExtent(from, start + typed.length, from, start + typed.length);
        return true;
      },
    },
  } as unknown as Window & typeof globalThis;
  const inner: RichBox = create_rich_box(win, host);
  // The session reads the text through this box, so the reads of a walk are counted.
  const box = new Proxy(inner, { get: (target, key) => (key === "value" && value_reads++, Reflect.get(target, key, target)) });
  const exec = (command: "insertText" | "delete" | "undo" | "redo", text?: string) => (command === "undo" || command === "redo" ? win.document.execCommand(command) : run_command(win, host, inner, command, text));
  // The rows as `parts` writes them, with each link and image where it stands.
  const markup = () => kept.map((leaf) => (leaf.localName === "br" ? "\n" : leaf.localName ? "![]" : leaf.parentNode === host ? leaf.data : `[${leaf.data}]`)).join("");
  return { win, box, exec, log, reads: () => reads, undo_steps: () => undo_stack.length, markup, value_reads: () => value_reads, merge_next_edit: () => void (merges_next = true), add_text_neutral_step: () => void undo_stack.push([kept, kept.map(({ data }) => data)]) };
}

const in_rows = (rows: string[]): string[] => rows.flatMap((row, at) => (at ? ["\n", row] : [row]));

// `VGJ` through the session, as a host runs it.
async function join_all_rows(editor: ReturnType<typeof quote_editor>, accept_changed = true, keys = "VGJ", saved?: SavedSession) {
  const toasts: string[] = [];
  const session = create_session<object>({
    focused_: () => editor.box,
    as_box_: () => editor.box as unknown as TextBox,
    is_secret_: () => false,
    show_toast_: (message) => void toasts.push(message),
    accept_changed_: accept_changed,
    set_mode_: () => {},
    set_part_: () => {},
    block: () => undefined,
    load_block_: () => Promise.resolve({ ok: true }),
    indent: () => ({ width: 2, expand: true }),
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: () => Promise.resolve(undefined),
    write_registers_: () => {},
    exec: editor.exec,
  }, saved);
  const press = (key: string) => {
    const outcome = session.run([key], undefined, undefined);
    if (!(outcome instanceof Promise) && !outcome.ok && outcome.message) toasts.push(outcome.message);
  };
  session.start();
  editor.box.setSelectionRange(0, 0);
  const type = (typed: string) => {
    for (const key of typed) if (session.on_token(key) === "pass") press(key);
  };
  type(keys);
  // A key read in visual mode tells its refusal a moment later.
  await Promise.resolve();
  return { toasts, press, type, session };
}

test("J over thousands of rows of bare text is one edit and one undo step", async () => {
  const rows = Array.from({ length: 5000 }, (_, row) => `> row ${row}`);
  for (const editor of [quote_editor(in_rows(rows)), quote_editor([rows.join("\n")])]) {
    const was = editor.markup();
    const { toasts, press } = await join_all_rows(editor);
    assert.equal(editor.markup(), rows.join(" "));
    assert.equal(editor.log.length, 1);
    assert.ok(editor.reads() <= 3, `${editor.reads()} reads`);
    press("u");
    assert.equal(editor.markup(), was);
    assert.deepEqual(toasts, []);
  }
});

test("J keeps the links and images of the rows between rows of bare text", async () => {
  const editor = quote_editor(["one", "\n", "two", "\n", "three ", "[link]", " end", "\n", "four", "\n", "![]", "\n", "five", "\n", "six", "\n", "seven"]);
  const { toasts } = await join_all_rows(editor);
  assert.equal(editor.markup(), "one two three [link] end four ![] five six seven");
  assert.ok(editor.log.every((typed) => !/link|\ufffc/.test(typed)), editor.log.join("|"));
  assert.deepEqual(toasts, []);
});

test("J types the no-break spaces and tabs of a row as they were", async () => {
  const editor = quote_editor(in_rows(["one", "10\u00a0km\tfar", "three"]));
  await join_all_rows(editor);
  assert.equal(editor.markup(), "one 10\u00a0km\tfar three");
  assert.equal(editor.log.length, 1);
});

test("J joins a row with a placeholder character of its own without typing it", async () => {
  const editor = quote_editor(in_rows(["one", "a\ufffcb", "three"]));
  await join_all_rows(editor);
  assert.equal(editor.markup(), "one a\ufffcb three");
});

const LINKED = Array.from({ length: 400 }, (_, row) => [...(row ? ["\n"] : []), `[link ${row}]`, " end"]).flat();

test("a J that gives up restores every row, reads the text a few times only and leaves the typing before it", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => (now += 10));
  for (const accept_changed of [true, false]) {
    const editor = quote_editor(LINKED);
    const earlier = quote_editor(LINKED).markup();
    editor.box.setSelectionRange(0, 0);
    editor.exec("insertText", "typed ");
    const was = editor.markup();
    assert.notEqual(was, earlier);
    const { toasts } = await join_all_rows(editor, accept_changed);
    assert.ok(editor.log.length > 40, `${editor.log.length} joins before it gave up`);
    assert.deepEqual(toasts, ["The selection is too large"]);
    assert.equal(editor.markup(), was);
    assert.equal(editor.undo_steps(), 1, "only the step of the typing is left");
    assert.ok(editor.reads() < 8, `${editor.reads()} reads`);
  }
});

test("a J that gives up takes no unread undo step when the page cancelled some joins", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => (now += 10));
  const editor = quote_editor(LINKED, (nth) => nth % 2 === 0);
  const was = editor.markup();
  await join_all_rows(editor);
  assert.ok(editor.log.length > 40);
  assert.equal(editor.box.sure_steps_, 0);
  assert.equal(editor.markup(), was);
});

test("a J that gives up leaves the typing before it in an editor that takes the undo key and walks several edits in one step", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => (now += 10));
  const editor = quote_editor(LINKED);
  editor.box.setSelectionRange(0, 0);
  for (const word of ["older ", "newer "]) editor.exec("insertText", word);
  const was = editor.markup();
  const typed_steps = editor.undo_steps();
  const browser_undo = () => editor.win.document.execCommand("undo");
  // Five joins in a step. The typing is a step of its own.
  const take_key = (event: Event) => {
    if (editor.undo_steps() <= typed_steps) browser_undo();
    else for (let nth = 0; nth < 5 && editor.undo_steps() > typed_steps; nth++) browser_undo();
    event.preventDefault();
    return false;
  };
  Object.assign(editor.box.host_, { dispatchEvent: take_key });
  const { toasts } = await join_all_rows({ ...editor, exec: (command, text) => run_command(editor.win, editor.box.host_, editor.box, command, text) });
  assert.ok(editor.log.length > 40);
  assert.deepEqual(toasts, ["The selection is too large"]);
  assert.equal(editor.markup(), was);
  assert.equal(editor.undo_steps(), typed_steps);
});

test("a delete of the empty row below a split quote takes that row's own break and leaves the quote's last one", () => {
  type Item = { nodeType: number; localName?: string; data?: string; parentNode?: Item; childNodes: Item[]; textContent?: string };
  const inside = (outer: Item, node: unknown): boolean => outer === node || outer.childNodes.some((child) => inside(child, node));
  const item = (localName: string | undefined, childNodes: Item[], data?: string): Item => {
    const made: Item = { nodeType: localName ? 1 : 3, ...(localName ? { localName } : {}), ...(data === undefined ? {} : { data }), childNodes, get textContent() { return data ?? childNodes.map((child) => child.textContent).join(""); } };
    for (const child of childNodes) child.parentNode = made;
    return Object.assign(made, { contains: (node: unknown) => inside(made, node), closest: () => null, querySelector: () => null });
  };
  const text = (data: string) => item(undefined, [], data);
  // What Enter in a plain-text reply quote leaves: two halves with a `<br>` of their own between them.
  const split_quote = (rows: string[], start: number, end: number, tail = "span") => {
    const quote_break = item("br", []);
    const row_break = item("br", []);
    const quote = item("span", [...rows.slice(0, -1).flatMap((row) => [text(row), item("br", [])]), text(rows.at(-1)!), quote_break]);
    const host = item("body", [quote, row_break, item(tail, [text("Body"), item("br", [])])]);
    const selection = { anchorNode: host, anchorOffset: 0, focusNode: host, focusOffset: 0, setBaseAndExtent: (anchorNode: Item, anchorOffset: number, focusNode: Item, focusOffset: number) => void Object.assign(selection, { anchorNode, anchorOffset, focusNode, focusOffset }), getRangeAt: () => ({ setEndAfter: (node: Item) => void Object.assign(selection, { focusNode: node.parentNode, focusOffset: node.parentNode!.childNodes.indexOf(node) + 1 }) }) };
    const win = {
      MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [{}]; } },
      getSelection: () => selection,
      getComputedStyle: (element: Item) => ({ display: element.localName === "br" ? "inline" : "block", whiteSpace: "pre-wrap" }),
      document: {
        documentElement: host,
        createRange: () => ({ getClientRects: () => [{ left: 0, right: 0, top: 0, bottom: 0, width: 1 }], setStart() {}, setEnd() {}, comparePoint: () => 1 }),
        execCommand: (command: string) => {
          const { anchorNode: from, anchorOffset, focusNode: to, focusOffset } = selection;
          if (command !== "delete") return false;
          if (from === host && to === host) host.childNodes.splice(anchorOffset, focusOffset - anchorOffset);
          else {
            assert.equal(from.parentNode, to.parentNode, "a delete over the border of the quote takes its last break");
            const { childNodes } = from.parentNode!;
            from.data = from.data!.slice(0, anchorOffset) + to.data!.slice(focusOffset);
            childNodes.splice(childNodes.indexOf(from) + 1, childNodes.indexOf(to) - childNodes.indexOf(from));
          }
          return true;
        },
      },
    } as unknown as Window & typeof globalThis;
    const element = host as unknown as HTMLElement;
    const box = create_rich_box(win, element);
    const was = box.value;
    Object.defineProperties(box, { selectionStart: { value: start }, selectionEnd: { value: end } });
    assert.equal(run_command(win, element, box, "delete"), true);
    assert.ok(quote.childNodes.includes(quote_break) && !host.childNodes.includes(row_break));
    return [was, box.value];
  };
  assert.deepEqual(split_quote(["ab"], 2, 3), ["ab\n\nBody", "ab\nBody"]);
  assert.deepEqual(split_quote(["ab", "cd"], 4, 6), ["ab\ncd\n\nBody", "ab\nc\nBody"]);
  assert.deepEqual(split_quote(["ab", "cd"], 3, 7, "div"), ["ab\ncd\n\nBody", "ab\nBody"]);
});

// A body of rows, each a link and a word, so a case change over them is one cut for each row.
const BODY = Array.from({ length: 500 }, (_, row) => [...(row ? ["\n"] : []), `[link ${row}]`, " word"]).flat();

const edit_session = (editor: ReturnType<typeof quote_editor>, keys: string) => join_all_rows(editor, true, keys);

test("u after an edit over 300 rows of 500 reads the text a constant number of times, not once for each undo step", async () => {
  const editor = quote_editor(BODY);
  const was = editor.markup();
  const { press } = await edit_session(editor, "V299j~");
  assert.notEqual(editor.markup(), was);
  assert.ok(editor.undo_steps() >= 300, `${editor.undo_steps()} undo steps`);
  const before = editor.value_reads();
  press("u");
  assert.equal(editor.markup(), was);
  assert.equal(editor.undo_steps(), 0);
  assert.ok(editor.value_reads() - before <= 40, `${editor.value_reads() - before} reads for one u`);
});

test("redo of an edit over 300 rows reads the text a constant number of times too", async () => {
  const editor = quote_editor(BODY);
  const { press } = await edit_session(editor, "V299j~");
  const edited = editor.markup();
  press("u");
  const before = editor.value_reads();
  press("<C-r>");
  assert.equal(editor.markup(), edited);
  assert.ok(editor.value_reads() - before <= 40, `${editor.value_reads() - before} reads for one redo`);
});

test("u takes only the last edit and leaves an older large edit, and each u and redo keeps its own bound", async () => {
  const editor = quote_editor(BODY);
  const original = editor.markup();
  const { press, type } = await edit_session(editor, "V299j~");
  const large = editor.markup();
  type("V30j~");
  const small = editor.markup();
  assert.notEqual(small, large);
  press("u");
  assert.equal(editor.markup(), large, "the small edit only");
  press("u");
  assert.equal(editor.markup(), original);
  press("<C-r>");
  assert.equal(editor.markup(), large);
  press("<C-r>");
  assert.equal(editor.markup(), small);
});

test("u after an edit that follows recent typing, also one merged into it, leaves the typing", async () => {
  for (const merges of [false, true]) {
    const editor = quote_editor(BODY);
    editor.box.setSelectionRange(0, 0);
    editor.exec("insertText", "typed ");
    const typed = editor.markup();
    if (merges) editor.merge_next_edit();
    const { press } = await edit_session(editor, "V299j~");
    press("u");
    // Where the page merged the first cut into the typing, no step shows the text between them. The walk then takes its one step of history and still leaves the typing.
    if (merges) assert.ok(editor.markup().startsWith("[typed link 0] word\n"), "the typing stays");
    else assert.equal(editor.markup(), typed);
  }
});

test("an editor with a history of its own reports no landed cuts, so no undo step is skipped unread", async () => {
  for (const [class_name, skips] of [["", true], [".ProseMirror", false]] as const) {
    const editor = quote_editor(BODY, () => false, class_name);
    await edit_session(editor, "V299j~");
    assert.equal(editor.box.landed_cuts_! > 9, skips, class_name);
  }
});

test("an editor that takes the undo key and merges the cuts into two steps undoes exactly the last group", async () => {
  const editor = quote_editor(BODY);
  const original = editor.markup();
  const via_box = { ...editor, exec: (command: "insertText" | "delete" | "undo" | "redo", text?: string) => run_command(editor.win, editor.box.host_, editor.box, command, text) };
  const { type, press } = await join_all_rows(via_box, true, "V2j~");
  const small = editor.markup();
  const base = editor.undo_steps();
  // The page's own history takes the key: one press undoes half of the steps the large edit made.
  Object.assign(editor.box.host_, {
    dispatchEvent: (event: Event) => {
      const group = editor.undo_steps() - (editor.undo_steps() > base ? base : 0);
      for (let left = Math.ceil(group / 2); left > 0; left--) editor.win.document.execCommand("undo");
      event.preventDefault();
      return false;
    },
  });
  type("V299j~");
  assert.ok(editor.undo_steps() - base >= 300);
  press("u");
  assert.equal(editor.markup(), small, "the large group, and no step of the older one");
  press("u");
  assert.equal(editor.markup(), original);
});

test("a step that changed no text after a large edit ends the u before the edit's steps, as it does without the skipping", async () => {
  const editor = quote_editor(BODY);
  const original = editor.markup();
  const { press } = await edit_session(editor, "V299j~");
  const edited = editor.markup();
  editor.add_text_neutral_step();
  const steps = editor.undo_steps();
  press("u");
  assert.equal(editor.markup(), edited);
  assert.equal(editor.undo_steps(), steps - 1, "only the formatting step");
  press("u");
  assert.equal(editor.markup(), original);
});

test("u after an edit the page refused in part leaves the typing before it", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => (now += 10));
  for (const accept_changed of [true, false]) {
    const editor = quote_editor(BODY, (nth) => nth >= 1 && nth % 3 === 0);
    editor.box.setSelectionRange(0, 0);
    editor.exec("insertText", "typed ");
    const typed = editor.markup();
    const { press } = await join_all_rows(editor, accept_changed, "V299j~");
    assert.equal(editor.markup(), typed, `the refused edit left nothing, accept_changed ${accept_changed}`);
    const steps = editor.undo_steps();
    press("u");
    // No group of the session is left, so the one step of the page's history is the typing.
    assert.equal(editor.undo_steps(), steps - 1);
  }
});

test("u after . over a large edit takes only the repeat, and 2u takes a large and a small group", async () => {
  const editor = quote_editor(BODY);
  const original = editor.markup();
  const { press, type } = await edit_session(editor, "V299j~");
  const edited = editor.markup();
  type(".");
  const repeated = editor.markup();
  assert.notEqual(repeated, edited);
  const before = editor.value_reads();
  press("u");
  assert.equal(editor.markup(), edited);
  assert.ok(editor.value_reads() - before <= 40, `${editor.value_reads() - before} reads`);
  type("V4j~");
  type("2u");
  assert.equal(editor.markup(), original);
});

test("a stored group with a missing or bad sure walks as one with none", async () => {
  for (const sure of [undefined, "many", -5, 1.5, 1e9, null]) {
    const editor = quote_editor(BODY);
    const original = editor.markup();
    const { session } = await edit_session(editor, "V299j~");
    const saved = session.save();
    const bad = JSON.parse(JSON.stringify(saved)) as SavedSession;
    bad.groups = bad.groups.map((group) => (typeof group === "number" ? group : { ...group, sure: sure as number }));
    const { press } = await join_all_rows(editor, true, "", bad);
    press("u");
    assert.equal(editor.markup(), original, String(sure));
  }
});

test("u after a changed landing, where some cuts made no undo entry, still restores exactly", async () => {
  // A join the page cancels leaves its line break, which differs from the asked text in blanks only, so accept_changed takes the landing.
  const editor = quote_editor(LINKED, (nth) => nth % 20 === 1);
  // Older typing, which a walk that goes too far would take.
  editor.box.setSelectionRange(0, 0);
  editor.exec("insertText", "typed ");
  const original = editor.markup();
  const { press, toasts } = await join_all_rows(editor, true);
  assert.deepEqual(toasts, []);
  assert.notEqual(editor.markup(), original);
  assert.ok(editor.undo_steps() > 300 && editor.undo_steps() < 391, `${editor.undo_steps()} steps`);
  press("u");
  assert.equal(editor.markup(), original);
});

test("an edit that lands without a command of the box takes no count from the edit before it", async () => {
  const editor = quote_editor(BODY.slice(0, 40));
  // The page's undo step count of an earlier edit, left on the box. This edit's exec never reaches `run_command`, which would reset it.
  editor.box.landed_cuts_ = 300;
  const direct = { ...editor, exec: (command: "insertText" | "delete" | "undo" | "redo", text?: string) => editor.win.document.execCommand(command, false, text) };
  const { session } = await join_all_rows(direct, true, "V~");
  const [group] = session.save().groups;
  assert.equal(typeof group === "object" && group.sure, 0);
});

for (const [name, start, end, insert] of [["delete", 4, 5, ""], ["put", 5, 5, "x "]] as const) {
  test(`a ${name} that leaves a blank the page collapses is not typed again`, () => {
    const editor = text_editor("a  b  c", false, "normal");
    assert.equal(editor.box.value, "a b c");
    assert.equal(editor.run(start, end, insert), true);
    assert.equal(editor.log.length, 1);
    assert.equal(editor.box.landed_cuts_, 1);
  });
}
