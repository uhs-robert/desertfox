import assert from "node:assert/strict";
import { test } from "node:test";
import { FIND_TEXT_PATTERN, find_reply_of, find_toast_of, make_find_page_handlers, create_strip_find_handlers, FIND_NEEDS_NEWER_MODULE, FIND_PRIVATE_REFUSAL } from "../../src/commands/find.ts";
import { cleaned_find_text } from "../../src/shared/find_line.ts";
import type { FindPageDeps, StripFindDeps } from "../../src/commands/find.ts";
import type { CommandContext } from "../../src/shared/command.ts";

const CTX: CommandContext = { tab_id: 7, window_id: 1, frame_id: 0, mode: "normal" };
const reply = (result: number, current: number, total: number, limit = 1000) => JSON.stringify({ result, current, total, limit });

function make(over: Partial<FindPageDeps> = {}) {
  const log = { calls: [] as [string, unknown][], lines: [] as string[], toasts: [] as string[] };
  const deps: FindPageDeps = {
    is_private: async () => false,
    open_find_line: async (_tab, direction) => (log.lines.push(direction), true),
    call: async (kind, args) => (log.calls.push([kind, args]), { ok: true, value: reply(0, 3, 12) }),
    read_selection: async () => "chosen",
    toast: async (_ctx, message, kind) => void log.toasts.push(`${kind}: ${message}`),
    ...over,
  };
  return { handlers: make_find_page_handlers(deps), log };
}

test("the toast shows the place among the matches, a wrap, a capped count and a miss", () => {
  assert.deepEqual(find_toast_of({ result: 0, current: 3, total: 12, limit: 1000 }, "x"), { message: "3/12", kind: "info" });
  assert.equal(find_toast_of({ result: 2, current: 1, total: 12, limit: 1000 }, "x").message, "1/12 (wrapped)");
  assert.equal(find_toast_of({ result: 0, current: 5, total: -1, limit: 1000 }, "x").message, "5/1000+");
  assert.equal(find_toast_of({ result: 0, current: 5, total: 1000, limit: 1000 }, "x").message, "5/1000+");
  assert.equal(find_toast_of({ result: 0, current: -1, total: -1, limit: -1 }, "x").message, "Found");
  assert.deepEqual(find_toast_of({ result: 1, current: 0, total: 0, limit: 1000 }, "needle"), { message: 'No match for "needle"', kind: "warning" });
  assert.equal(find_toast_of({ result: 1, current: 0, total: 0, limit: 1000 }, "").message, "No match");
  assert.ok(find_toast_of({ result: 1, current: 0, total: 0, limit: 1000 }, "y".repeat(500)).message.length < 100, "a long text is cut in the toast");
});

test("the module's reply is read as foreign input: whole numbers only", () => {
  assert.deepEqual(find_reply_of(reply(0, 1, 2)), { result: 0, current: 1, total: 2, limit: 1000 });
  for (const bad of [undefined, "", "nope", "[]", "{}", JSON.stringify({ result: "0", current: 1, total: 2, limit: 3 }), JSON.stringify({ result: 0, current: 1.5, total: 2, limit: 3 }), JSON.stringify({ result: 0, current: 1, total: 2 })]) assert.equal(find_reply_of(bad), undefined, String(bad));
});

test("/ and ? open the find line the way they search, and nothing is searched yet", async () => {
  const { handlers, log } = make();
  await handlers.open(CTX, { direction: "forward", source: "typed" });
  await handlers.open(CTX, { direction: "backward", source: "typed" });
  assert.deepEqual(log.lines, ["forward", "backward"]);
  assert.deepEqual(log.calls, []);
});

const COUNTED: CommandContext = { ...CTX, count: 3 };

test("a counted n steps the Finder that many times and toasts once, with the wrap of any step", async () => {
  const replies = [reply(0, 11, 12), reply(0, 12, 12), reply(2, 1, 12)];
  const { handlers, log } = make({ call: async (kind, args) => (log.calls.push([kind, args]), { ok: true, value: replies.shift()! }) });
  await handlers.again(COUNTED, false);
  assert.equal(log.calls.length, 3);
  assert.deepEqual(log.toasts, ["info: 1/12 (wrapped)"]);
});

test("a counted n keeps the wrap of a middle step and says nothing of one that did not wrap", async () => {
  const replies = [reply(0, 11, 12), reply(2, 1, 12), reply(0, 2, 12)];
  const { handlers, log } = make({ call: async () => ({ ok: true, value: replies.shift()! }) });
  await handlers.again(COUNTED, true);
  assert.deepEqual(log.toasts, ["info: 2/12 (wrapped)"]);
  const calm = make({ call: async () => ({ ok: true, value: reply(0, 5, 12) }) });
  await calm.handlers.again(COUNTED, true);
  assert.deepEqual(calm.log.toasts, ["info: 5/12"]);
});

test("a count above the total drops whole laps, and a count with no known total stops at the bound", async () => {
  const known = make({ call: async (kind, args) => (known.log.calls.push([kind, args]), { ok: true, value: reply(0, 3, 12) }) });
  await known.handlers.again({ ...CTX, count: 1_000_000_007 }, false);
  // The first call, then (1_000_000_006 mod 12) more.
  assert.equal(known.log.calls.length, 1 + (1_000_000_006 % 12));
  assert.deepEqual(known.log.toasts, ["info: 3/12 (wrapped)"]);
  const capped = make({ call: async (kind, args) => (capped.log.calls.push([kind, args]), { ok: true, value: reply(0, 3, 1000, 1000) }) });
  await capped.handlers.again({ ...CTX, count: Number.MAX_SAFE_INTEGER }, false);
  assert.equal(capped.log.calls.length, 100);
  const unknown = make({ call: async (kind, args) => (unknown.log.calls.push([kind, args]), { ok: true, value: reply(0, -1, -1, -1) }) });
  await unknown.handlers.again({ ...CTX, count: 5000 }, false);
  assert.equal(unknown.log.calls.length, 100);
});

test("a counted word search (3*) searches once, then steps on in the same direction, with one toast", async () => {
  const replies = [reply(0, 10, 12), reply(0, 11, 12), reply(2, 12, 12)];
  const { handlers, log } = make({ call: async (kind, args) => (log.calls.push([kind, args]), { ok: true, value: replies.shift()! }) });
  await handlers.open(COUNTED, { direction: "backward", source: "word" });
  assert.deepEqual(log.calls, [["find.search", { tab_id: 7, text: "chosen", backwards: 1 }], ["find.again", { tab_id: 7, reverse: 0 }], ["find.again", { tab_id: 7, reverse: 0 }]]);
  assert.deepEqual(log.toasts, ['info: 12/12 (wrapped)']);
});

test("a typed line ignores the count, and a word search with no count is one call", async () => {
  const typed = make();
  await typed.handlers.open(COUNTED, { direction: "forward", source: "typed" });
  assert.deepEqual(typed.log.calls, []);
  const word = make();
  await word.handlers.open(CTX, { direction: "forward", source: "word" });
  assert.equal(word.log.calls.length, 1);
});

test("a counted n stops at a miss and at a refusal, and without a count it is one call", async () => {
  const miss = make({ call: async (kind, args) => (miss.log.calls.push([kind, args]), { ok: true, value: reply(1, 0, 0) }) });
  await miss.handlers.again(COUNTED, false);
  assert.equal(miss.log.calls.length, 1);
  assert.deepEqual(miss.log.toasts, ["warning: No match"]);
  let calls = 0;
  const refusing = make({ call: async () => (++calls === 2 ? { ok: false, error: "gone" } : { ok: true, value: reply(0, 3, 12) }) });
  await assert.rejects(refusing.handlers.again(COUNTED, false), /gone/);
  assert.equal(calls, 2);
  assert.deepEqual(refusing.log.toasts, []);
  const single = make();
  await single.handlers.again(CTX, false);
  assert.equal(single.log.calls.length, 1);
});

test("a find line that cannot open says so", async () => {
  const { handlers } = make({ open_find_line: async () => false });
  await assert.rejects(handlers.open(CTX, { direction: "forward", source: "typed" }), /needs the browser module's command line panel/);
});

test("Enter in the line searches the text as typed and toasts the place", async () => {
  const { handlers, log } = make();
  await handlers.text(CTX, { text: "a.*b", direction: "backward" });
  assert.deepEqual(log.calls, [["find.search", { tab_id: 7, text: "a.*b", backwards: 1 }]]);
  assert.deepEqual(log.toasts, ["info: 3/12"]);
});

test("* and # search the selected text, cleaned of runs of white space", async () => {
  const { handlers, log } = make({ read_selection: async () => "  two\n words " });
  await handlers.open(CTX, { direction: "backward", source: "word" });
  assert.deepEqual(log.calls, [["find.search", { tab_id: 7, text: "two words", backwards: 1 }]]);
});

test("* with no selection, or on a page the module cannot read, is refused with no search", async () => {
  const empty = make({ read_selection: async () => "" });
  await assert.rejects(empty.handlers.open(CTX, { direction: "forward", source: "word" }), /Select a word first/);
  const unreadable = make({ read_selection: async () => undefined });
  await assert.rejects(unreadable.handlers.open(CTX, { direction: "forward", source: "word" }), /The browser module could not read the selection here/);
  assert.deepEqual([...empty.log.calls, ...unreadable.log.calls], []);
});

test("a long selection is cut to the search limit", async () => {
  const { handlers, log } = make({ read_selection: async () => "w".repeat(400) });
  await handlers.open(CTX, { direction: "forward", source: "word" });
  assert.equal(((log.calls[0]![1] as { text: string }).text).length, 256);
});

test("a private tab is refused before the line opens or the module is asked", async () => {
  const { handlers, log } = make({ is_private: async () => true });
  for (const run of [() => handlers.open(CTX, { direction: "forward", source: "typed" }), () => handlers.open(CTX, { direction: "forward", source: "word" }), () => handlers.text(CTX, { text: "x", direction: "forward" }), () => handlers.again(CTX, false)]) await assert.rejects(run(), new RegExp(FIND_PRIVATE_REFUSAL));
  assert.deepEqual([...log.calls, ...log.lines], []);
});

test("n and N ask the module to repeat, the same way or the other", async () => {
  const { handlers, log } = make();
  await handlers.again(CTX, false);
  await handlers.again(CTX, true);
  assert.deepEqual(log.calls, [["find.again", { tab_id: 7, reverse: 0 }], ["find.again", { tab_id: 7, reverse: 1 }]]);
});

test("the module's refusals come back as the refusal text, an older module's as an install hint", async () => {
  const refused = (error: string) => make({ call: async () => ({ ok: false, error }) }).handlers.text(CTX, { text: "x", direction: "forward" });
  await assert.rejects(refused("Find is off in private tabs"), /Find is off in private tabs/);
  await assert.rejects(refused("Needs the browser module"), /Find on this page needs the browser module/);
  await assert.rejects(refused("the kind is not on the allow list"), new RegExp(FIND_NEEDS_NEWER_MODULE));
  await assert.rejects(refused("find.search backwards has the wrong shape"), new RegExp(FIND_NEEDS_NEWER_MODULE));
});

test("a reply that is not whole numbers is refused and toasts nothing", async () => {
  const { handlers, log } = make({ call: async () => ({ ok: true, value: "{\"result\":\"x\"}" }) });
  await assert.rejects(handlers.text(CTX, { text: "x", direction: "forward" }), /gave no answer/);
  assert.deepEqual(log.toasts, []);
});

test("a command with no tab is refused", async () => {
  const { handlers } = make();
  await assert.rejects(handlers.text({ ...CTX, tab_id: undefined }, { text: "x", direction: "forward" }), /No page to search/);
});

test("the schema counts code points and lets through what the cleaning keeps", () => {
  const schema = new RegExp(FIND_TEXT_PATTERN);
  assert.ok(schema.test("\u{1F600}".repeat(256)), "256 emoji are 256 characters");
  assert.equal(schema.test("\u{1F600}".repeat(257)), false);
  assert.ok(schema.test(`a\u2028b\u2029c`), "U+2028 and U+2029 pass, as the cleaning allows");
  for (const bad of ["", "a\tb", "a\u200db", "a\ud800b"]) assert.equal(schema.test(bad), false, JSON.stringify(bad));
  const cleaned = cleaned_find_text(`a\u2028b${"\u{1F600}".repeat(300)}`);
  assert.ok(schema.test(cleaned) && [...cleaned].length === 256, "whatever the cleaning gives passes the schema");
});

test("a core with no find handler gets the install hint", async () => {
  const { handlers } = make({ call: async () => ({ ok: false, error: "no handler for this kind" }) });
  await assert.rejects(handlers.text(CTX, { text: "x", direction: "forward" }), new RegExp(FIND_NEEDS_NEWER_MODULE));
});

test("each key of the strip find goes to the module as a typed step, and only Enter toasts", async () => {
  const { handlers, log } = make();
  await handlers.strip(CTX, { step: "type", text: "ab" });
  await handlers.strip(CTX, { step: "end", text: "" });
  assert.deepEqual(log.toasts, []);
  await handlers.strip(CTX, { step: "commit", text: "ab" });
  assert.deepEqual(log.calls, [["strip_find.search", { tab_id: 7, text: "ab", step: 0 }], ["strip_find.search", { tab_id: 7, text: "", step: 2 }], ["strip_find.search", { tab_id: 7, text: "ab", step: 1 }]]);
  assert.deepEqual(log.toasts, ["info: 3/12"]);
});

test("the strip find refuses a private tab before it sends the text, and says so when the module is older", async () => {
  const private_tab = make({ is_private: async () => true });
  await assert.rejects(private_tab.handlers.strip(CTX, { step: "type", text: "a" }), new RegExp(FIND_PRIVATE_REFUSAL));
  assert.deepEqual(private_tab.log.calls, []);
  const older = make({ call: async () => ({ ok: false, error: "no handler for this kind" }) });
  await assert.rejects(older.handlers.strip(CTX, { step: "type", text: "a" }), new RegExp(FIND_NEEDS_NEWER_MODULE));
  await assert.rejects(older.handlers.strip(CTX, { step: "commit", text: "a" }), new RegExp(FIND_NEEDS_NEWER_MODULE));
});

function make_strip(over: Partial<StripFindDeps> = {}) {
  const log = { opened: [] as number[], refused: [] as string[], toasts: [] as string[] };
  const handlers = create_strip_find_handlers({
    is_private: async () => false,
    open_line: async (tab_id) => (log.opened.push(tab_id), true),
    refuse: async (_tab, message) => void log.refused.push(message),
    toast: async (_tab, message, kind) => void log.toasts.push(`${kind}: ${message}`),
    ...over,
  });
  return { handlers, log };
}

test("the strip's ask opens the line over its tab, and refuses a private tab or a missing panel with a notice", async () => {
  const { handlers, log } = make_strip();
  await handlers["strip_find.ask"]({ tab_id: 7 });
  assert.deepEqual(log.opened, [7]);
  const private_tab = make_strip({ is_private: async () => true });
  await private_tab.handlers["strip_find.ask"]({ tab_id: 7 });
  assert.deepEqual([private_tab.log.opened, private_tab.log.refused], [[], [FIND_PRIVATE_REFUSAL]]);
  const no_panel = make_strip({ open_line: async () => false });
  await no_panel.handlers["strip_find.ask"]({ tab_id: 7 });
  assert.match(no_panel.log.refused[0]!, /needs the browser module's command line panel/);
  await assert.rejects(handlers["strip_find.ask"]({}), /No tab/);
});

test("n and N in the strip toast the place, the wrap and a miss as the page find does, and a bad report shows nothing", async () => {
  const { handlers, log } = make_strip();
  await handlers["strip_find.report"]({ tab_id: 7, result: 0, current: 2, total: 5 });
  await handlers["strip_find.report"]({ tab_id: 7, result: 2, current: 1, total: 5 });
  await handlers["strip_find.report"]({ tab_id: 7, result: 1, current: 0, total: 0 });
  assert.deepEqual(log.toasts, ["info: 2/5", "info: 1/5 (wrapped)", "warning: No match"]);
  for (const bad of [{ tab_id: 7, result: 3, current: 1, total: 1 }, { tab_id: 7, result: 0, current: -1, total: 1 }, { tab_id: 7, result: 0, current: 1.5, total: 1 }, { tab_id: 7, result: 0, current: 1, total: 99999999 }, { result: 0, current: 1, total: 1 }]) await handlers["strip_find.report"](bad);
  assert.equal(log.toasts.length, 3);
  const private_tab = make_strip({ is_private: async () => true });
  await private_tab.handlers["strip_find.report"]({ tab_id: 7, result: 0, current: 1, total: 1 });
  assert.deepEqual([private_tab.log.toasts, private_tab.log.refused], [[], [FIND_PRIVATE_REFUSAL]]);
});
