// `u` and `<C-r>` that type a text back, in a modeled page: two contenteditable boxes over the one undo history of the browser, with the real box, edit order and session on them. The second box is an editor with a history of its own, unless a test says otherwise.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { create_rich_box, run_command } from "../../src/shared/vim_rich/box.ts";
import type { RichBox } from "../../src/shared/vim_rich/box.ts";
import { after_edit, before_edit, newest_run } from "../../src/shared/vim_rich/edit_order.ts";
import { retype } from "../../src/shared/vim_rich/retype.ts";
import type { TextBox } from "../../src/shared/vim_session/direct_adapter.ts";
import { create_session } from "../../src/shared/vim_session/session.ts";

const NOT_POSSIBLE = "Not possible after the edits in another box";
const IN_THE_WAY = "Edits in another box are in the way";

type Char = { char: string; is_bold: boolean };
type Host = HTMLElement & { chars: Char[]; attribute: string; left_behind: string; text: { data: string }; isConnected: boolean };
// `tears` is a row split whose undo the browser breaks off: the rows are one again, but the step stays, with no event and no selection. Taken again, it puts a part in twice.
type Step = { host: Host; input_type: string; before: Char[]; after: Char[]; tears?: boolean };
type PageEvent = { type: string; inputType: string; data: string | undefined; isTrusted: boolean; defaultPrevented: boolean; is_stopped: boolean; composedPath: () => unknown[]; preventDefault: () => void; stopImmediatePropagation: () => void };
type Listener = (event: PageEvent) => void;

const chars_of = (text: string, is_bold = false): Char[] => [...text].map((char) => ({ char, is_bold }));
const text_of = (chars: Char[]): string => chars.map(({ char }) => char).join("");
const html_of = ({ chars, attribute, left_behind }: Host): string => {
  const marked = chars.map(({ char, is_bold }) => (char === "\n" ? `</p><p>` : is_bold ? `<b>${char}</b>` : char)).join("");
  return `<p${attribute}>${marked.replaceAll("</b><b>", "")}</p>${left_behind}`;
};

// `*` around a text makes it bold.
function open_page(t: TestContext, first: string, second = "other", { is_other_plain = false } = {}) {
  const listeners: [type: string, listener: Listener][] = [];
  const changed = new Set<{ host: unknown; has_changes: boolean }>();
  const selection = { node: null as unknown, start: 0, end: 0 };
  const done: Step[] = [];
  let undone: Step[] = [];
  // Where the last new row left the caret.
  let row_caret = -1;
  const page = {
    // A listener of the page that runs first keeps the events of an undo from every other one.
    hides_undos: false,
    // What the page itself does at each event, after the listeners of the extension.
    on_event: (_event: PageEvent, _host: Host): void => {},
    // The browser breaks off its undo of the oldest row split of the next edit.
    tears_next_split: false,
    // The page moved the focus to a form field inside the first box, and what went into that field.
    is_in_field: false,
    field_text: "",
    log: [] as string[],
  };
  const make_host = (marked: string, is_editor: boolean): Host => {
    const chars = marked.split("*").flatMap((part, nth) => chars_of(part, nth % 2 === 1));
    const text = { nodeType: 3, data: text_of(chars), parentElement: null as unknown, parentNode: null as unknown, get length() { return this.data.length; } };
    const host = { nodeType: 1, localName: "div", childNodes: [text], chars, attribute: "", left_behind: "", text, isConnected: true, contains: (node: unknown) => node === text || node === host, closest: (selector: string) => (is_editor && selector.includes(".ProseMirror") ? host : null), getAttribute: () => null, querySelectorAll: () => [], dispatchEvent: () => true };
    text.parentElement = text.parentNode = host;
    Object.defineProperty(text, "isConnected", { get: () => host.isConnected });
    Object.defineProperty(host, "innerHTML", { get: () => html_of(host as unknown as Host) });
    return host as unknown as Host;
  };
  const a = make_host(first, false);
  const b = make_host(second, !is_other_plain);
  let focused = a;
  const host_of = (node: unknown): Host => ([a, b].find((host) => host.contains(node as Node)) ?? a);
  const select = (node: unknown, start: number, end: number): void => {
    page.is_in_field = false;
    // A selection in a box moves the focus there. The model keeps it in the one text node, also where that is empty.
    focused = host_of(node);
    Object.assign(selection, { node: focused.text, start, end });
  };
  const put = (host: Host, chars: Char[]): void => {
    host.chars = chars;
    host.text.data = text_of(chars);
    for (const observer of changed) observer.has_changes ||= observer.host === host;
  };
  const fire = (type: string, inputType: string, host: Host, data?: string, path: unknown[] = [host]): boolean => {
    const event: PageEvent = { type, inputType, data, isTrusted: true, defaultPrevented: false, is_stopped: false, composedPath: () => path, preventDefault: () => void (event.defaultPrevented = type === "beforeinput"), stopImmediatePropagation: () => void (event.is_stopped = true) };
    page.log.push(`${type === "input" ? "" : "before "}${host === a ? "a" : "b"} ${inputType}`);
    for (const [heard, listener] of [...listeners]) if (heard === type && !event.is_stopped && !(page.hides_undos && inputType === "historyUndo")) listener(event);
    if (!event.is_stopped) page.on_event(event, host);
    return !event.defaultPrevented;
  };
  const edit = (inputType: string, insert: string): boolean => {
    const host = focused;
    if (page.is_in_field) {
      if (fire("beforeinput", inputType, host, insert, [{ localName: "input" }, host])) page.field_text += insert;
      return true;
    }
    if (!fire("beforeinput", inputType, host, insert)) return false;
    const [start, end] = host.contains(selection.node as Node) ? [Math.min(selection.start, selection.end), Math.max(selection.start, selection.end)] : [0, 0];
    if (start === end && !insert) return false;
    const step: Step = { host, input_type: inputType, before: host.chars, after: [...host.chars.slice(0, start), ...chars_of(insert), ...host.chars.slice(end)] };
    if (page.tears_next_split && insert === "\n") [step.tears, page.tears_next_split] = [true, false];
    // New rows at one caret are one step.
    const last = done.at(-1);
    const joins = last?.host === host && last.input_type === inputType && inputType === "insertParagraph" && start === end && start === row_caret;
    if (joins) last.after = step.after;
    else done.push(step);
    row_caret = inputType === "insertParagraph" ? start + 1 : -1;
    undone = [];
    put(host, step.after);
    select(host.text, start + insert.length, start + insert.length);
    fire("input", inputType, host, insert);
    return true;
  };
  const walk = (is_undo: boolean): boolean => {
    if (!selection.node) return false;
    const [from, to] = is_undo ? [done, undone] : [undone, done];
    const step = from.at(-1);
    if (!step) return false;
    if (is_undo && step.tears) {
      put(step.host, step.before);
      step.before = [...step.before, ...step.before.slice(-1)];
      step.tears = false;
      undone = [];
      selection.node = null;
      return true;
    }
    to.push(from.pop()!);
    // A step on nodes that the page took out changes nothing, sends no event and leaves no selection.
    if (!step.host.isConnected) return !(selection.node = null);
    put(step.host, is_undo ? step.before : step.after);
    [selection.node, selection.start, selection.end] = [step.host.text, 0, 0];
    fire("input", is_undo ? "historyUndo" : "historyRedo", step.host);
    return true;
  };
  const live_selection = {
    get anchorNode() { return selection.node; },
    get focusNode() { return selection.node; },
    get anchorOffset() { return selection.start; },
    get focusOffset() { return selection.end; },
    get rangeCount() { return selection.node ? 1 : 0; },
    containsNode: () => false,
    collapse: (node: unknown, at: number) => select(node, at, at),
    setBaseAndExtent: (node: unknown, start: number, _node: unknown, end: number) => select(node, start, end),
  };
  const win = {
    MutationObserver: class {
      host: unknown;
      has_changes = false;
      observe(host: unknown) {
        Object.assign(this, { host, has_changes: false });
        changed.add(this);
      }
      disconnect() {
        changed.delete(this);
      }
      takeRecords() {
        const records = this.has_changes ? [{ type: "characterData", target: this.host }] : [];
        this.has_changes = false;
        return records;
      }
    },
    KeyboardEvent: class {
      defaultPrevented = false;
    },
    navigator: { platform: "Linux x86_64" },
    getComputedStyle: () => ({ display: "block", whiteSpace: "pre-wrap" }),
    getSelection: () => live_selection,
    document: {
      // Asked for a caret in the empty text, which has one place only.
      createRange: () => ({ setStart: () => {}, comparePoint: () => 1 }),
      execCommand: (name: string, _ui: boolean, text = "") => {
        if (name === "undo" || name === "redo") return walk(name === "undo");
        if (name === "insertParagraph") return edit("insertParagraph", "\n");
        // It answers true also when the page cancels it.
        return name === "delete" ? edit("deleteContentBackward", "") : (edit("insertText", text), true);
      },
    },
    addEventListener: (type: string, listener: Listener) => void listeners.push([type, listener]),
    removeEventListener: (type: string, listener: Listener) => void listeners.splice(listeners.findIndex((entry) => entry[0] === type && entry[1] === listener), 1),
  };
  const real_win = win as unknown as Window & typeof globalThis;
  const boxes = new Map([a, b].map((host) => [host, create_rich_box(real_win, host)]));
  const box_of = (host: Host): RichBox => boxes.get(host)!;
  for (const box of boxes.values()) {
    box.retype_ = (history, is_undo, walk_page) => retype(real_win, box, history, is_undo, walk_page);
    // The model has no layout to scroll.
    delete box.reveal_;
  }
  win.addEventListener("beforeinput", (event) => {
    const box = boxes.get(event.composedPath()[0] as Host);
    if (box) before_edit(box);
  });
  win.addEventListener("input", (event) => after_edit(box_of(event.composedPath()[0] as Host), event.inputType, selection.node as Node));
  let is_inserting = false;
  let toast: string | undefined;
  const session = create_session<Host>({
    focused_: () => focused,
    as_box_: (field) => field ? (box_of(field) as unknown as TextBox) : undefined,
    is_secret_: () => false,
    // The keys after a count tell their message here, not to the caller.
    show_toast_: (said) => void (toast = said),
    set_mode_: (mode) => {
      is_inserting = mode === "insert";
      session.exit(mode);
    },
    set_part_: () => {},
    block: () => undefined,
    indent: () => ({ width: 4, expand: true }),
    load_block_: () => undefined,
    hold_keys_: () => {},
    drop_held_: () => {},
    read_register_: async () => undefined,
    write_registers_: () => {},
    exec: (command, text) => run_command(real_win, focused, box_of(focused), command, text),
  });
  const go = (host: Host): void => {
    session.exit();
    select(host.text, 0, 0);
    session.start();
  };
  go(a);
  // The module of the edit order holds the runs of every page of this file, and passes those whose nodes are gone.
  t.after(() => void (a.isConnected = b.isConnected = false));
  return {
    a,
    b,
    page,
    listeners,
    go,
    caret: () => selection.start,
    is_focused: (host: Host) => focused === host,
    // An editor draws a text of its own.
    draw: (host: Host, text: string) => put(host, chars_of(text)),
    undo: () => walk(true),
    redo: () => walk(false),
    // A command of a page script, in the box with the focus.
    insert: (text: string) => edit("insertText", text),
    // The user types in a box with no vim mode.
    type: (host: Host, text: string): void => {
      session.exit();
      select(host.text, 0, 0);
      for (const char of text) edit("insertText", char);
      go(host === a ? b : a);
    },
    // The message of the last key.
    press: async (keys: string): Promise<string | undefined> => {
      let message: string | undefined;
      toast = undefined;
      for (const key of keys.match(/<[^>]+>|[^]/g)!) {
        if (is_inserting && key === "<Escape>") session.start(!(is_inserting = false));
        else if (is_inserting) (edit("insertText", key), session.count_input_());
        else if (session.on_token(key) === "pass") message = ((await session.run([key], undefined, undefined)) as { message?: string }).message;
      }
      await new Promise(setImmediate);
      return message ?? toast;
    },
  };
}
type Page = ReturnType<typeof open_page>;

// Presses keys one by one and checks both boxes and the message after each.
async function walks({ a, b, press }: Page, steps: [keys: string, html: string, message?: string][]): Promise<void> {
  const other = b.innerHTML;
  for (const [nth, [keys, html, message]] of steps.entries()) {
    const said = await press(keys);
    assert.deepEqual([a.innerHTML, said, b.innerHTML], [html, message, other], `step ${nth + 1}, ${keys}`);
  }
}

test("after typing in an editor with a history of its own, u types each older text of the box back, a count works, and Ctrl+R types the newer ones again", async (t) => {
  const page = open_page(t, "one two\nthree");
  await page.press("xx");
  await page.press("jdd");
  page.type(page.b, "new");
  await walks(page, [
    ["u", "<p>e two</p><p>three</p>"],
    ["2u", "<p>one two</p><p>three</p>"],
    ["u", "<p>one two</p><p>three</p>", "Nothing to undo"],
    ["<C-r>", "<p>ne two</p><p>three</p>"],
    ["2<C-r>", "<p>e two</p>"],
    ["<C-r>", "<p>e two</p>", "Nothing to redo"],
    ["3u", "<p>one two</p><p>three</p>"],
  ]);
  assert.equal(page.listeners.length, 2, "the typing leaves no listener behind");
});

test("a command made after the typing is one u by the page's own undo, the older ones are typed, and a new command drops what was to redo", async (t) => {
  const page = open_page(t, "abcdef");
  await page.press("xx");
  page.type(page.b, "new");
  await page.press("x");
  page.page.log.length = 0;
  await walks(page, [["u", "<p>cdef</p>"]]);
  assert.deepEqual(page.page.log, ["a historyUndo"]);
  await walks(page, [["u", "<p>bcdef</p>"], ["<C-r>", "<p>cdef</p>"], ["<C-r>", "<p>def</p>"], ["3u", "<p>abcdef</p>"], ["$x", "<p>abcde</p>"], ["<C-r>", "<p>abcde</p>", "Nothing to redo"], ["u", "<p>abcdef</p>"], ["u", "<p>abcdef</p>", "Nothing to undo"]]);
});

test("u whose goal is the empty text gives the empty box back, and Ctrl+R the text", async (t) => {
  const page = open_page(t, "");
  await page.press("ihi<Escape>");
  page.type(page.b, "new");
  await walks(page, [["u", "<p></p>"], ["u", "<p></p>", "Nothing to undo"], ["<C-r>", "<p>hi</p>"], ["u", "<p></p>"]]);
});

test("the caret goes to the start of the change, and stays where it was after a refusal", async (t) => {
  const page = open_page(t, "abc *def* ghi");
  await page.press("$x");
  page.type(page.b, "new");
  await page.press("0u");
  assert.equal(page.caret(), 10);
  await page.press("0wdw");
  page.type(page.b, "new");
  await walks(page, [["0ll", "<p>abc ghi</p>"], ["u", "<p>abc ghi</p>", NOT_POSSIBLE]]);
  assert.equal(page.caret(), 2);
});

test("where typing would lose a bold word, u types nothing and refuses, also for the older commands, and takes the page's own undo once the way is free", async (t) => {
  const page = open_page(t, "abc *def* ghi");
  await page.press("x");
  await page.press("wdw");
  page.type(page.b, "new");
  page.page.log.length = 0;
  await walks(page, [["u", "<p>bc ghi</p>", NOT_POSSIBLE], ["3u", "<p>bc ghi</p>", NOT_POSSIBLE], ["<C-r>", "<p>bc ghi</p>", "Nothing to redo"]]);
  assert.deepEqual(page.page.log, []);
  // The editor drew that text again, as after a message is sent.
  page.b.isConnected = false;
  await walks(page, [["u", "<p>bc <b>def</b> ghi</p>"], ["u", "<p>abc <b>def</b> ghi</p>"]]);
});

test("a plain box in the way still refuses, because an undo there clears it", async (t) => {
  const page = open_page(t, "abc", "other", { is_other_plain: true });
  await page.press("x");
  page.type(page.b, "new");
  await walks(page, [["u", "<p>bc</p>", IN_THE_WAY]]);
});

// What a page does to the typing, and what the box then shows and says.
const cancels = (event: PageEvent): void => {
  if (event.type === "beforeinput" && event.inputType === "insertParagraph") event.preventDefault();
};
for (const [name, on_event] of [
  ["cancels the new rows", () => cancels],
  ["writes something else", ({ insert }: Page) => (event: PageEvent) => {
    if (event.type !== "beforeinput" || event.inputType !== "insertText" || event.data === "Q") return;
    event.preventDefault();
    insert("Q");
  }],
  // As Lexical does, the editor there takes in the text of an event that something cancelled.
  ["moves the focus to the other box at each input event", ({ b, go, draw }: Page) => (event: PageEvent, host: Host) => {
    if (event.type === "beforeinput" && host === b) draw(b, `${event.data}other`);
    if (event.type === "input" && host !== b && !event.inputType.startsWith("history")) go(b);
  }],
] as const)
  test(`a page that ${name} gets its box back as it was, and the other box keeps its text, in both directions`, async (t) => {
    const page = open_page(t, "one\ntwo\nthree\nfour");
    await page.press("jd2j");
    page.type(page.b, "new");
    page.page.on_event = (on_event as (page: Page) => (event: PageEvent, host: Host) => void)(page);
    for (let presses = 1; presses < 4; presses++) {
      await page.press("$");
      page.page.log.length = 0;
      assert.equal(await page.press("u"), NOT_POSSIBLE);
      assert.equal(page.caret(), 2);
      const count = (pattern: RegExp): number => page.page.log.filter((line) => pattern.test(line)).length;
      assert.equal(count(/^a historyUndo/), count(/^a (insert|delete)/), "each step is taken back");
      assert.deepEqual([page.a.innerHTML, page.b.innerHTML], ["<p>one</p>", "<p>newother</p>"], `${presses}`);
      page.go(page.a);
      assert.equal(await page.press("<C-r>"), "Nothing to redo");
      assert.deepEqual([page.a.innerHTML, page.b.innerHTML], ["<p>one</p>", "<p>newother</p>"]);
    }
    page.page.on_event = () => {};
    await walks(page, [["u", "<p>one</p><p>two</p><p>three</p><p>four</p>"]]);
  });

test("a refused try right after a u by the page's own undo keeps the edits of the other box in the order, or a third box would take them back", async (t) => {
  const page = open_page(t, "one\ntwo");
  await page.press("jdd");
  page.type(page.b, "new");
  await walks(page, [["u", "<p>one</p><p>two</p>"], ["<C-r>", "<p>one</p>"]]);
  page.type(page.b, "more");
  await walks(page, [["0x", "<p>ne</p>"], ["u", "<p>one</p>"]]);
  page.page.on_event = cancels;
  await walks(page, [["u", "<p>one</p>", NOT_POSSIBLE], ["u", "<p>one</p>", NOT_POSSIBLE]]);
  assert.equal(newest_run()?.box_.host_, page.b);
  // A new command has the page's undo for itself, and nothing below it.
  page.page.on_event = () => {};
  await walks(page, [["x", "<p>ne</p>"], ["u", "<p>one</p>"], ["u", "<p>one</p><p>two</p>"]]);
});

test("a refused try takes back no more steps than the browser made of its edits, where it joined the new rows and the page left something behind", async (t) => {
  const page = open_page(t, "one\n\n\n\n\ntwo");
  await page.press("jdG");
  assert.equal(page.a.innerHTML, "<p>one</p>");
  page.type(page.b, "new");
  page.page.on_event = (event, host) => {
    if (event.type === "input" && event.inputType === "insertText" && host === page.a) page.a.left_behind = "<i></i>";
  };
  assert.equal(await page.press("u"), "The text changed");
  assert.deepEqual([page.a.innerHTML, page.b.innerHTML], ["<p>one</p><i></i>", "<p>newother</p>"]);
});

// Each page leaves a mark, so the box never looks restored.
for (const [name, on_input] of [
  ["undoes the typed text", ({ undo }: Page, type: string) => void (type === "insertText" && undo())],
  ["undoes the typed text and redoes it", ({ undo, redo }: Page, type: string) => void (type === "insertText" && undo() && redo())],
  ["undoes once more as the typing is taken back", ({ undo, page }: Page, type: string) => {
    if (type === "historyUndo" && page.log.filter((line) => line === "a historyUndo").length === 1) undo();
  }],
  ["hides the undos of the browser", ({ page }: Page) => void (page.hides_undos = true)],
] as const)
  test(`a refused try takes no step of the other box where the page ${name}`, async (t) => {
    const page = open_page(t, "one\ntwo\nthree");
    await page.press("jdj");
    page.type(page.b, "new");
    page.page.log.length = 0;
    page.page.on_event = (event, host) => {
      if (event.type !== "input" || host !== page.a) return;
      page.a.left_behind = "<i></i>";
      on_input(page, event.inputType);
    };
    assert.equal(await page.press("u"), "The text changed");
    assert.deepEqual([page.a.innerHTML, page.b.innerHTML], ["<p>one</p><i></i>", "<p>newother</p>"]);
  });

test("a page that moves the focus into a form field inside the box gets no text there", async (t) => {
  const page = open_page(t, "one\ntwo\nthree");
  await page.press("jdj");
  page.type(page.b, "new");
  page.page.on_event = (event, host) => {
    if (event.type === "input" && host === page.a) page.page.is_in_field = true;
  };
  await walks(page, [["u", "<p>one</p>", NOT_POSSIBLE]]);
  assert.equal(page.page.field_text, "");
});

test("a refused u keeps what Ctrl+R can bring back", async (t) => {
  const page = open_page(t, "one\ntwo");
  await page.press("jdd");
  page.type(page.b, "new");
  // The new row goes in, which clears what the browser could redo, and then the text of it does not.
  page.page.on_event = (event) => {
    if (event.type === "beforeinput" && event.data === "two") event.preventDefault();
  };
  await walks(page, [["0xx", "<p>e</p>"], ["2u", "<p>one</p>"], ["u", "<p>one</p>", NOT_POSSIBLE], ["u", "<p>one</p>", NOT_POSSIBLE], ["<C-r>", "<p>ne</p>"], ["<C-r>", "<p>e</p>"], ["<C-r>", "<p>e</p>", "Nothing to redo"], ["2u", "<p>one</p>"]]);
  // A new command drops it, as always.
  await walks(page, [["$x", "<p>on</p>"], ["<C-r>", "<p>on</p>", "Nothing to redo"]]);
});

// Each refusal over a new row takes back one step more than the order counted for it, so in the end the run of the typing before them looks undone.
test("many refusals after a typed u and Ctrl+R never leave the oldest edits of this box on top of the other one's", async (t) => {
  const page = open_page(t, "one\ntwo");
  await page.press("cjxyz<Escape>");
  page.type(page.b, "new");
  await walks(page, [["u", "<p>one</p><p>two</p>"], ["<C-r>", "<p>xyz</p>"]]);
  page.page.on_event = (event) => {
    if (event.type !== "beforeinput" || event.data !== "two") return;
    event.preventDefault();
    page.insert("Q");
  };
  for (let presses = 1; presses < 8; presses++) {
    await walks(page, [["u", "<p>xyz</p>", NOT_POSSIBLE]]);
    const run = newest_run()!;
    assert.ok(run.is_typed_back_ || run.box_.host_ === page.b, `after press ${presses}`);
  }
});

test("a page that leaves an attribute behind at each edit gets no step of the other box taken by the next u", async (t) => {
  const page = open_page(t, "one\ntwo");
  await page.press("jdd");
  page.type(page.b, "new");
  page.page.on_event = (event, host) => {
    if (event.type === "input" && host === page.a) page.a.attribute = ' data-seen="1"';
  };
  const left = '<p data-seen="1">one</p>';
  await walks(page, [["u", left, NOT_POSSIBLE], ["u", left, NOT_POSSIBLE], ["<C-r>", left, "Nothing to redo"], ["u", left, NOT_POSSIBLE]]);
});

test("a page that sets a new style at each edit gets a refused u as any other, and the command comes back once the other editor has drawn its text again", async (t) => {
  const page = open_page(t, "*abc* def");
  let height = 0;
  page.page.on_event = (event, host) => {
    if (event.type === "input" && host === page.a) page.a.attribute = ` style="min-height: ${++height}px"`;
  };
  await page.press("x");
  page.type(page.b, "new");
  const text = () => page.a.innerHTML.replace(/ style="[^"]*"/, "");
  assert.equal(await page.press("u"), NOT_POSSIBLE);
  assert.equal(text(), "<p><b>bc</b> def</p>");
  page.b.isConnected = false;
  assert.equal(await page.press("u"), undefined);
  assert.equal(text(), "<p><b>abc</b> def</p>");
  assert.equal(await page.press("<C-r>"), undefined);
  assert.equal(text(), "<p><b>bc</b> def</p>");
});

test("a Ctrl+R that the page refuses leaves the older text, and works once the page takes it", async (t) => {
  const page = open_page(t, "one\ntwo");
  await page.press("yyp");
  await page.press("ox<Escape>");
  page.type(page.b, "new");
  await page.press("u");
  const older = page.a.innerHTML;
  page.page.on_event = cancels;
  await walks(page, [["<C-r>", older, NOT_POSSIBLE], ["<C-r>", older, NOT_POSSIBLE]]);
  page.page.on_event = () => {};
  await walks(page, [["<C-r>", older.replace("one</p>", "one</p><p>x</p>")], ["u", older]]);
});

// The new rows go in over the text of a row, or below one that stays, whose text is then right as the undo breaks off.
for (const [name, keys, typed] of [
  ["over a row", "cjxyz<Escape>", "<p>xyz</p><p>three</p>"],
  ["below a row", "jdj", "<p>ne</p>"],
])
  test(`an undo that the browser breaks off while a refused try ${name} is taken back leaves the old text, and no later u or Ctrl+R doubles any`, async (t) => {
    const page = open_page(t, "one\ntwo\nthree");
    await page.press("x");
    await page.press(keys!);
    assert.equal(page.a.innerHTML, typed);
    page.type(page.b, "new");
    page.page.tears_next_split = true;
    // The page spoils one row, so the try fails.
    page.page.on_event = (event) => {
      if (event.type === "beforeinput" && event.inputType === "insertText" && event.data === "two") event.preventDefault();
    };
    await walks(page, [["u", typed!, NOT_POSSIBLE], ["u", typed!, NOT_POSSIBLE], ["<C-r>", typed!, "Nothing to redo"]]);
    page.page.on_event = () => {};
    const [older, first] = ["<p>ne</p><p>two</p><p>three</p>", "<p>one</p><p>two</p><p>three</p>"];
    await walks(page, [["u", older], ["u", first], ["u", first, "Nothing to undo"], ["2<C-r>", typed!]]);
  });
