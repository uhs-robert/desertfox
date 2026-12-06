import assert from "node:assert/strict";
import { test } from "node:test";
import { create_chrome_hints, key_step, label_parts, ranked_order, reading_order, target_rows, text_rows, token_of_key } from "../../src/background/chrome_hints.ts";
import type { ChromeHintDeps, LabelRow, TargetRow } from "../../src/background/chrome_hints.ts";
import { CHROME_HINT_MAX_PARTS, CHROME_HINT_PART_BYTES, CHROME_HINT_TEXT_CHARS, MAX_CHROME_HINT_TEXT_PARTS, EXTENSION_TO_MODULE_KINDS, MODULE_TO_EXTENSION_KINDS, json_bytes, validate_message } from "../../src/shared/browser_module_protocol.ts";
import { CHROME_HINTS_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { DEFAULT_HINT_LETTERS, make_labels } from "../../src/shared/hints/labels.ts";

type Sent = { kind: string; args: Record<string, number | string> };

const page_action_of: ChromeHintDeps["page_action"] = async (keys) => (keys === "; Y" ? { ok: true, action: "yank", filter: "links", rapid: true } : keys === "; y I" ? { ok: true, action: "yank", filter: "images" } : keys === "; l" ? { ok: true, action: "follow", filter: "links" } : keys === "f" ? { ok: true, action: "follow" } : keys === "; y l" ? { ok: true, action: "yank" } : { ok: false, problem: "This hint does not run on this page" });

function make({ collect = { ok: true } as { ok: true } | { ok: false; error: string }, pick = { ok: true } as { ok: true } | { ok: false; error: string }, colors = async () => "", page_action = page_action_of, key_line = false, module_reloads = false, letters = [...DEFAULT_HINT_LETTERS] as readonly string[], reload = { ok: true } as { ok: true; value?: string } | { ok: false; error: string }, yank_result = { ok: true } as { ok: true } | { ok: false; error: string }, start_tab = async (): Promise<number | undefined> => 55 } = {}) {
  const bucket = new Map<string, unknown>();
  const pushed: Sent[] = [];
  const called: Sent[] = [];
  const notes: string[] = [];
  const kinds: (string | undefined)[] = [];
  const yanks: number[] = [];
  const tabs_read: (number | undefined)[] = [];
  let next = 100;
  const deps: ChromeHintDeps = {
    storage: {
      get: async (key) => (bucket.has(key as string) ? { [key as string]: structuredClone(bucket.get(key as string)) } : {}),
      set: async (items) => void Object.entries(items).forEach(([key, value]) => bucket.set(key, structuredClone(value))),
      remove: async (key) => void bucket.delete(key as string),
    },
    push: async (kind, args) => {
      assert.ok(validate_message({ v: 1, id: "p1", kind, args }, EXTENSION_TO_MODULE_KINDS).ok, `${kind} does not pass the protocol's check`);
      pushed.push({ kind, args: args as Sent["args"] });
      return { ok: true };
    },
    call: async (kind, args) => {
      called.push({ kind, args: args as Sent["args"] });
      return kind === "chrome_hints.collect" || kind === "chrome_hints.collect_here" || kind === "devtools_hints.collect" || kind === "page_hints.collect" ? collect : kind.endsWith(".reload") ? reload : pick;
    },
    letters: async () => letters,
    colors,
    notify: async (_window_id, message, kind) => void (notes.push(message), kinds.push(kind)),
    new_session: () => next++,
    page_action,
    module_reloads: async () => module_reloads,
    key_line: async () => key_line,
    start_tab,
    yank: async (session, tab_id) => (yanks.push(session), tabs_read.push(tab_id), yank_result),
  };
  const hints = create_chrome_hints(deps);
  const session = () => bucket.get(CHROME_HINTS_STORAGE_KEY) as { session: number; labels?: LabelRow[]; tokens: string[] } | undefined;
  const draws = () => pushed.filter((sent) => sent.kind === "chrome_hints.draw");
  const shown = (gen: number) => draws().filter((draw) => draw.args.gen === gen).flatMap((draw) => JSON.parse(draw.args.labels as string) as LabelRow[]);
  return { hints, deps, bucket, pushed, called, notes, kinds, yanks, tabs_read, session, draws, shown };
}

const row = (id: number, left: number, top: number): TargetRow => [id, left, top, 24, 24];
const targets = (session: number, rows: TargetRow[], part = 0, parts = 1) => ({ session, part, parts, targets: JSON.stringify(rows) });
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("the extension's messages fit the protocol's kinds, and the part size stays under the kind's limit", () => {
  assert.equal(EXTENSION_TO_MODULE_KINDS["chrome_hints.draw"]!.max_bytes, CHROME_HINT_PART_BYTES);
  assert.equal(MODULE_TO_EXTENSION_KINDS["chrome_hints.targets"]!.max_bytes, CHROME_HINT_PART_BYTES);
  assert.equal(MODULE_TO_EXTENSION_KINDS["chrome_hints.key"]!.reply, false);
  const rows: LabelRow[] = make_labels(400, [...DEFAULT_HINT_LETTERS]).map((label, index) => [100000 + index, label]);
  const parts = label_parts(rows);
  assert.ok(parts.length > 1, "400 labels fit one part, so the split is not tested");
  assert.deepEqual(parts.flat(), rows);
  for (const part of parts) assert.ok(json_bytes({ v: 1, id: "x".repeat(32), kind: "chrome_hints.draw", sent_at: Date.now(), args: { session: 2 ** 31, gen: 999, part: 31, parts: 32, typed: "abcdefgh", labels: JSON.stringify(part) } })! <= CHROME_HINT_PART_BYTES);
});

test("the module's targets are foreign input: a part with any row that is not five whole numbers is dropped", () => {
  assert.deepEqual(target_rows("[[1,2,3,4,5]]"), [[1, 2, 3, 4, 5]]);
  for (const bad of ["", "{}", "[[1,2,3,4]]", "[[0,2,3,4,5]]", '[[1,2,3,4,"5"]]', "[[1,2,3,4,5.5]]", "[[1,2,3,4,5,6]]", JSON.stringify(Array.from({ length: 401 }, (_, id) => [id + 1, 0, 0, 1, 1]))]) assert.equal(target_rows(bad), undefined, bad);
});

test("labels go in reading order: by row, then left to right", () => {
  assert.deepEqual(reading_order([row(1, 300, 40), row(2, 10, 80), row(3, 10, 42), row(4, 100, 0)]).map(([id]) => id), [4, 3, 1, 2]);
});

test("a key narrows, drops a letter that continues no label, takes one back on Backspace and picks on the last letter", () => {
  const labels: LabelRow[] = [[11, "a"], [12, "sa"], [13, "ss"]];
  const none: undefined[] = [];
  assert.deepEqual(key_step(labels, none, [], "s"), { view: { typed: "s", ids: [12, 13] }, tokens: ["s"] });
  assert.deepEqual(key_step(labels, none, [], "S"), { view: { typed: "s", ids: [12, 13] }, tokens: ["S"] });
  assert.deepEqual(key_step(labels, none, ["s"], "s"), { pick: 13 });
  assert.deepEqual(key_step(labels, none, [], "a"), { pick: 11 });
  assert.equal(key_step(labels, none, ["s"], "q"), undefined);
  assert.deepEqual(key_step(labels, none, ["s"], "<Backspace>"), { view: { typed: "", ids: [11, 12, 13] }, tokens: ["s", "<Backspace>"] });
  for (const token of ["<Backspace>", "<Enter>", "<Tab>", "<S-Tab>"]) assert.equal(key_step(labels, none, [], token), undefined, token);
  for (const token of ["r", "R"]) assert.deepEqual(key_step(labels, none, [], token), { reload: true });
  assert.equal(key_step(labels, none, ["s"], "r"), undefined, "r with a label half typed is no reload");
  assert.deepEqual(key_step(labels, none, [], "<Space>"), { rapid_toggle: true, view: { typed: "", ids: labels.map(([id]) => id) } }, "Space in label mode is the rapid toggle");
  assert.equal(key_step(labels, none, [], "/"), undefined, "text mode opened with no text to type against");
});

test("a long run of Tab in text mode never fills the kept keys, so Enter, Backspace and typing still work after it", () => {
  // 70 targets whose texts all match the empty text, so Tab walks them in page order.
  const labels: LabelRow[] = Array.from({ length: 70 }, (_, index) => [index + 1, `l${index}`]);
  const texts = labels.map(([id]) => `item ${id}`);
  const press = (tokens: string[], ...keys: string[]) => {
    for (const key of keys) {
      const step = key_step(labels, texts, tokens, key);
      assert.ok(step && "tokens" in step, `${key} after ${tokens.length} kept keys changed nothing`);
      tokens = step.tokens;
    }
    return tokens;
  };
  const tabbed = press(["/"], ...Array<string>(100).fill("<Tab>"));
  assert.ok(tabbed.length <= 36, `the kept keys grew to ${tabbed.length}`);
  assert.deepEqual(key_step(labels, texts, tabbed, "<Enter>"), { pick: 31 }, "Enter did not pick the 101st match counted round the 70");
  const back = press(tabbed, ...Array<string>(5).fill("<S-Tab>"));
  assert.deepEqual(key_step(labels, texts, back, "<Enter>"), { pick: 26 });
  assert.ok(key_step(labels, texts, tabbed, "<Backspace>"), "Backspace was dropped");
  const typed = press(tabbed, "1");
  assert.deepEqual(typed, ["/", "1"], "Tabs that typing reset stayed kept");
});

test("a start sends one collect, and the labels go out once every part of the targets is in, in any order", async () => {
  const { hints, called, session, draws, shown } = make();
  assert.deepEqual(await hints.start(7), { ok: true });
  assert.equal(called[0]!.kind, "chrome_hints.collect");
  const number = session()!.session;
  assert.deepEqual(called[0]!.args, { session: number, window_id: 7, colors: "" });
  await hints.handlers["chrome_hints.targets"](targets(number, [row(5, 0, 0)], 1, 2));
  assert.equal(draws().length, 0, "labels went out with a part missing");
  await hints.handlers["chrome_hints.targets"](targets(number, [row(4, 50, 0)], 0, 2));
  assert.deepEqual(shown(1), [[5, "a"], [4, "s"]]);
  assert.equal(draws()[0]!.args.typed, "");
});

test("a part read twice, a part of another session and a part that disagrees on the count change nothing", async () => {
  const { hints, session, draws } = make();
  await hints.start(7);
  const number = session()!.session;
  await hints.handlers["chrome_hints.targets"](targets(number + 1, [row(1, 0, 0)]));
  await hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)], 0, 3));
  await hints.handlers["chrome_hints.targets"](targets(number, [row(2, 0, 0)], 1, 2));
  await hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)], 0, 3));
  assert.equal(draws().length, 0);
  await hints.handlers["chrome_hints.targets"](targets(number, [row(3, 0, 0)], 2, 3));
  await hints.handlers["chrome_hints.targets"](targets(number, [row(3, 0, 0)], 2, 3));
  assert.equal(draws().length, 0, "a part read twice counted as another part");
  await hints.handlers["chrome_hints.targets"](targets(number, [row(9, 0, 0)], 1, 3));
  assert.equal(draws().length, 1);
  await hints.handlers["chrome_hints.targets"](targets(number, [row(9, 0, 0)], 1, 3));
  assert.equal(draws().length, 1, "a part after the labels went out drew again");
});

test("keys narrow in order once, a key read twice or out of order is skipped, and the last letter picks and ends the session", async () => {
  const { hints, session, shown, called } = make();
  await hints.start(7);
  const number = session()!.session;
  // Ten targets with nine letters: the first label splits into two-letter labels.
  await hints.handlers["chrome_hints.targets"](targets(number, Array.from({ length: 10 }, (_, index) => row(index + 1, index * 30, 0))));
  const labels = session()!.labels!;
  const long = labels.find(([, label]) => label.length === 2)!;
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: long[1][0]! });
  assert.deepEqual(session()!.tokens, [long[1][0]]);
  assert.ok(shown(2).every(([, label]) => label.startsWith(long[1][0]!)) && shown(2).length === 2);
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: "Backspace" });
  await hints.handlers["chrome_hints.key"]({ session: number + 1, seq: 2, key: "Backspace" });
  assert.deepEqual(session()!.tokens, [long[1][0]], "a key read twice or of another session ran");
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 2, key: long[1][1]! });
  await flush();
  assert.equal(session(), undefined, "the session outlived its pick");
  assert.deepEqual(called.at(-1), { kind: "chrome_hints.pick", args: { session: number, id: long[0] } });
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 3, key: "a" });
  assert.equal(called.filter((call) => call.kind === "chrome_hints.pick").length, 1, "a key after the pick picked again");
});

test("a refused pick tells the user, a refused collect drops the session, and an end from the module drops it too", async () => {
  const refused = make({ collect: { ok: false, error: "Nothing to hint here" } });
  assert.deepEqual(await refused.hints.start(7), { ok: false, error: "Nothing to hint here" });
  assert.equal(refused.session(), undefined);
  // The collect's reply can be lost after the module started a session, which would then hold the keys.
  assert.deepEqual(refused.pushed, [{ kind: "chrome_hints.clear", args: { session: 100 } }], "a failed collect left the module's session alone");

  const { hints, session, notes } = make({ pick: { ok: false, error: "The hint's target moved" } });
  await hints.start(7);
  const number = session()!.session;
  await hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)]));
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: "a" });
  await flush();
  assert.deepEqual(notes, ["The hint's target moved"]);

  await hints.start(7);
  const next = session()!.session;
  await hints.handlers["chrome_hints.end"]({ session: number });
  assert.equal(session()?.session, next, "an older session's end dropped the newer one");
  await hints.handlers["chrome_hints.end"]({ session: next });
  assert.equal(session(), undefined);
});

test("a second start replaces the first, so the first session's targets and keys find nothing", async () => {
  const { hints, session, draws } = make();
  await hints.start(7);
  const first = session()!.session;
  await hints.start(8);
  const second = session()!.session;
  assert.notEqual(first, second);
  await hints.handlers["chrome_hints.targets"](targets(first, [row(1, 0, 0)]));
  assert.equal(draws().length, 0);
  await hints.handlers["chrome_hints.targets"](targets(second, [row(2, 0, 0)]));
  assert.equal(draws()[0]!.args.session, second);
});

test("a part count above the protocol's limit and a part index outside the count are dropped before anything is stored", async () => {
  const { hints, session, draws } = make();
  await hints.start(7);
  const number = session()!.session;
  for (const [part, parts] of [[0, 2 ** 40], [0, CHROME_HINT_MAX_PARTS + 1], [0, 0], [-1, 2], [2, 2], [5, 2]]) {
    await hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)], part, parts));
  }
  assert.deepEqual(session(), { session: number, window_id: 7, targets: {}, tokens: [], seq: 0, gen: 0 });
  await hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)], 0, 1));
  assert.equal(draws().length, 1, "a bad part blocked a good one");
});

test("a second start whose collect is refused clears the first session in chrome too, so its labels do not hold the keys", async () => {
  // The first collect starts a session, and the second is refused because the focus moved into a field.
  const collect: { ok: true } | { ok: false; error: string } = { ok: true };
  const { hints, session, pushed } = make({ collect });
  await hints.start(7);
  const first = session()!.session;
  Object.assign(collect, { ok: false, error: "Leave the field first" });
  await hints.start(7);
  const cleared = pushed.filter((sent) => sent.kind === "chrome_hints.clear").map((sent) => sent.args.session);
  assert.ok(cleared.includes(first), "the first session was left in chrome");
  assert.equal(session(), undefined);
});

test("a start the module asks for from chrome focus hands its token back in a collect_here that names no window, and a refusal tells the user", async () => {
  const { hints, called, session, notes } = make();
  assert.equal(MODULE_TO_EXTENSION_KINDS["chrome_hints.want"]!.reply, true, "a start read twice would run twice");
  await hints.handlers["chrome_hints.want"]({ start: 4242 });
  assert.deepEqual(called.map((sent) => sent.kind), ["chrome_hints.collect_here"]);
  assert.deepEqual(called[0]!.args, { session: session()!.session, start: 4242, colors: "" });
  assert.ok(validate_message({ v: 1, id: "c1", kind: "chrome_hints.collect_here", args: called[0]!.args }, EXTENSION_TO_MODULE_KINDS).ok);
  assert.equal("window_id" in session()!, false);

  const refused = make({ collect: { ok: false, error: "The window is not in front" } });
  // The throw is the error reply.
  await assert.rejects(refused.hints.handlers["chrome_hints.want"]({ start: 1 }));
  await assert.rejects(refused.hints.handlers["chrome_hints.want"]({ start: 2 }));
  assert.equal(refused.session(), undefined);
  assert.deepEqual(refused.notes, ["The window is not in front", "The window is not in front"]);
  assert.deepEqual(notes, []);
});

test("a start the user cancelled or let expire before the extension answered ends silently, and another refusal still tells the user", async () => {
  const stale = make({ collect: { ok: false, error: "The hint key is stale" } });
  await stale.hints.handlers["chrome_hints.want"]({ start: 1 });
  assert.deepEqual(stale.notes, []);
  assert.equal(stale.session(), undefined);
  const nothing = make({ collect: { ok: false, error: "Nothing to hint here" } });
  await assert.rejects(nothing.hints.handlers["chrome_hints.want"]({ start: 1 }));
  assert.deepEqual(nothing.notes, ["Nothing to hint here"]);
});

test("a start whose colors read outlasts a newer start sends no collect, so the module keeps the newer session", async () => {
  let release_first: (colors: string) => void = () => undefined;
  let reads = 0;
  const colors = () => (reads++ === 0 ? new Promise<string>((resolve) => (release_first = resolve)) : Promise.resolve(""));
  const { hints, called, session, notes } = make({ colors });
  const first = hints.start(7);
  await flush();
  const first_session = session()!.session;
  await hints.start(8);
  const second_session = session()!.session;
  release_first("");
  assert.deepEqual(await first, { ok: true });
  const collected = called.filter((sent) => sent.kind === "chrome_hints.collect").map((sent) => sent.args.session);
  assert.deepEqual(collected, [second_session], `the older start ${first_session} collected after the newer one`);
  assert.equal(session()!.session, second_session);
  assert.deepEqual(notes, []);
});

test("a DevTools ask starts a session on the DevTools kinds: the collect hands the ask back, and draw, pick and clear go to the DevTools file", async () => {
  const { hints, called, pushed, session, notes } = make();
  await hints.handlers["devtools_hints.ask"]({ ask: 77 });
  const number = session()!.session;
  assert.deepEqual(called, [{ kind: "devtools_hints.collect", args: { session: number, ask: 77, colors: "" } }]);
  assert.ok(validate_message({ v: 1, id: "c1", kind: "devtools_hints.collect", args: called[0]!.args }, EXTENSION_TO_MODULE_KINDS).ok);
  assert.equal("window_id" in session()!, false);
  await hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0), row(2, 40, 0)]));
  assert.deepEqual(pushed.map((sent) => sent.kind), ["devtools_hints.draw"]);
  const first_label = (JSON.parse(pushed[0]!.args.labels as string) as LabelRow[])[0]![1];
  for (const [seq, key] of [...first_label].entries()) await hints.handlers["chrome_hints.key"]({ session: number, seq: seq + 1, key });
  await flush();
  assert.deepEqual(called.at(-1), { kind: "devtools_hints.pick", args: { session: number, id: 1 } });
  // A chrome start replaces the DevTools session, which the DevTools file clears.
  await hints.handlers["devtools_hints.ask"]({ ask: 78 });
  const second = session()!.session;
  await hints.start(7);
  assert.ok(pushed.some((sent) => sent.kind === "devtools_hints.clear" && sent.args.session === second), "the DevTools session was left showing");
  assert.equal(pushed.some((sent) => sent.kind.startsWith("chrome_hints.")), false);
  assert.deepEqual(notes, []);
  assert.equal(MODULE_TO_EXTENSION_KINDS["devtools_hints.ask"]!.reply, true, "an ask read twice would clear the session it started");
});

test("a refused DevTools collect clears the DevTools session, tells the user why, and a stale ask ends silently", async () => {
  const refused = make({ collect: { ok: false, error: "Nothing to hint here" } });
  await assert.rejects(refused.hints.handlers["devtools_hints.ask"]({ ask: 5 }));
  assert.deepEqual(refused.pushed, [{ kind: "devtools_hints.clear", args: { session: 100 } }]);
  assert.deepEqual(refused.notes, ["Nothing to hint here"]);
  assert.equal(refused.session(), undefined);
  const stale = make({ collect: { ok: false, error: "The hint key is stale" } });
  await stale.hints.handlers["devtools_hints.ask"]({ ask: 5 });
  assert.deepEqual(stale.notes, []);
  const junk = make();
  await junk.hints.handlers["devtools_hints.ask"]({ ask: "5" });
  assert.deepEqual(junk.called, []);
});

test("a hint key on one of Firefox's own pages hands the token back with the action of its binding, and a hint that cannot run there tells the user and fails the reply", async () => {
  const { hints, called, session, notes } = make();
  assert.equal(MODULE_TO_EXTENSION_KINDS["page_hints.want"]!.reply, true, "a start read twice would run twice");
  await hints.handlers["page_hints.want"]({ start: 77, keys: "; y l", count: 0 });
  assert.deepEqual(called.map((sent) => sent.kind), ["page_hints.collect"]);
  assert.deepEqual(called[0]!.args, { session: session()!.session, start: 77, action: "yank", colors: "" });
  assert.ok(validate_message({ v: 1, id: "c1", kind: "page_hints.collect", args: called[0]!.args }, EXTENSION_TO_MODULE_KINDS).ok);
  assert.deepEqual(notes, []);

  const other = make();
  // The throw is the error reply, which ends the module's start at once.
  await assert.rejects(other.hints.handlers["page_hints.want"]({ start: 78, keys: "; v", count: 0 }));
  assert.deepEqual(other.called, [], "a refused hint still asked the module to collect");
  assert.deepEqual(other.notes, ["This hint does not run on this page"]);
  assert.equal(other.session(), undefined);

  const stale = make({ collect: { ok: false, error: "The hint key is stale" } });
  await stale.hints.handlers["page_hints.want"]({ start: 79, keys: "f", count: 0 });
  assert.deepEqual(stale.notes, []);

  const refused = make({ collect: { ok: false, error: "Nothing to hint here" } });
  await assert.rejects(refused.hints.handlers["page_hints.want"]({ start: 80, keys: "f", count: 0 }), "a refused collect told the module that its start worked");
  assert.deepEqual(refused.notes, ["Nothing to hint here"]);
  assert.equal(refused.session(), undefined);
});

test("a page start whose action loads after a newer start began sends nothing, so the newer session stays", async () => {
  let release = () => {};
  const slow = make({ page_action: (keys) => (keys === "f" ? new Promise((resolve) => (release = () => resolve({ ok: true, action: "follow" }))) : page_action_of(keys)) });
  const older = slow.hints.handlers["page_hints.want"]({ start: 80, keys: "f", count: 0 });
  await flush();
  await slow.hints.handlers["page_hints.want"]({ start: 81, keys: "; y l", count: 0 });
  const newer = slow.session()!.session;
  release();
  await assert.rejects(older);
  assert.deepEqual(slow.called.map((sent) => sent.args.start), [81], "the older start still asked the module to collect");
  assert.equal(slow.session()?.session, newer, "the older start replaced the newer session");
  assert.deepEqual(slow.pushed.filter((sent) => sent.kind === "chrome_hints.clear"), [], "the older start cleared the newer session");
});

test("a typed-line start whose tab read is overtaken by a key start sends nothing, so the newer session stays", async () => {
  let release = () => {};
  let reads = 0;
  // Only the line start's read waits. The key start's own read answers at once.
  const raced = make({ start_tab: () => (reads++ === 0 ? new Promise<number>((resolve) => (release = () => resolve(55))) : Promise.resolve(55)) });
  const pending = raced.hints.start_line(91, { ok: true, action: "yank", filter: "links" });
  await flush();
  await raced.hints.handlers["page_hints.want"]({ start: 92, keys: "; y l", count: 0 });
  const newer = raced.session()!.session;
  release();
  assert.deepEqual(await pending, { ok: false, error: "The hint key is stale" });
  assert.deepEqual(raced.called.map((sent) => sent.args.start), [92], "the line start asked the module to collect");
  assert.equal(raced.session()?.session, newer, "the line start replaced the newer session");
});

test("a newer start during a grab's source pick makes the target pass stale, so it starts nothing and the newer session stays", async () => {
  const run = make({ page_action: async (keys) => (keys === "; g g" ? { ok: true, action: "grab", filter: "draggable" } : page_action_of(keys)), pick: { ok: true, value: "4242" } as never });
  await run.hints.handlers["page_hints.want"]({ start: 300, keys: "; g g", count: 0 });
  const number = run.session()!.session;
  await run.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)]));
  let release = () => {};
  const call = run.deps.call;
  run.deps.call = async (kind, args) => {
    if (kind !== "chrome_hints.pick") return call(kind, args);
    await new Promise<void>((resolve) => (release = resolve));
    return call(kind, args);
  };
  await run.hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: run.session()!.labels![0]![1] });
  await flush();
  await run.hints.handlers["page_hints.want"]({ start: 301, keys: "; y l", count: 0 });
  const newer = run.session()!.session;
  release();
  await flush();
  await flush();
  assert.deepEqual(run.called.filter((sent) => sent.kind === "page_hints.collect").map((sent) => sent.args.start), [300, 301], "the stale target pass asked the module to collect");
  assert.equal(run.session()?.session, newer, "the stale target pass replaced the newer session");
});

// ---- Text mode: `/`, Tab, Shift-Tab, Enter and Backspace, run by the page's picker over the texts the module sent.

const texts = (session: number, rows: [number, string][], part = 0, parts = 1) => ({ session, part, parts, texts: JSON.stringify(rows) });

// A started session of four targets in a row with their texts in, keyed in order from `seq` 1 on.
async function text_session(options: Parameters<typeof make>[0] = {}) {
  const run = make(options);
  await run.hints.start(7);
  const number = run.session()!.session;
  await run.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0), row(2, 40, 0), row(3, 80, 0), row(4, 120, 0)]));
  await run.hints.handlers["chrome_hints.texts"](texts(number, [[1, "Reload"], [2, "Settings"], [3, "Search settings"], [4, "Bookmarks"]]));
  let seq = 0;
  const key = (token: string, key = token) => run.hints.handlers["chrome_hints.key"]({ session: number, seq: ++seq, key, token });
  const last = () => run.draws().at(-1)!.args;
  const last_ids = () => (JSON.parse(last().labels as string) as LabelRow[]).map(([id]) => id);
  const picks = () => run.called.filter((call) => call.kind === "chrome_hints.pick").map((call) => call.args.id);
  return { ...run, number, key, last, last_ids, picks };
}

test("a key's token comes from the module, or from an older module's key, and only a key the picker takes has one", () => {
  assert.equal(token_of_key({ key: "Tab", token: "<S-Tab>" }), "<S-Tab>");
  for (const [key, token] of [["Tab", "<Tab>"], ["Enter", "<Enter>"], ["Backspace", "<Backspace>"], [" ", "<Space>"], ["/", "/"], ["A", "A"]] as const) assert.equal(token_of_key({ key }), token, key);
  for (const token of ["<C-c>", "<F1>", "<Escape>", "ab", "\u0007", "\u202e"]) assert.equal(token_of_key({ key: "x", token }), undefined, token);
  assert.equal(token_of_key({ key: "ArrowDown" }), undefined);
});

test("the module's texts are foreign input: a part with any row that is not an id and a short plain text is dropped whole", () => {
  assert.deepEqual(text_rows('[[1,"Reload"]]'), [[1, "Reload"]]);
  for (const bad of ["", "{}", '[[0,"a"]]', '[[1,""]]', "[[1,2]]", '[[1,"a","b"]]', JSON.stringify([[1, "x".repeat(CHROME_HINT_TEXT_CHARS + 1)]]), JSON.stringify([[1, "a\u0000b"]]), JSON.stringify([[1, "a\u202eb"]])]) assert.equal(text_rows(bad), undefined, bad);
});

test("/ shows every target with a text, typed text narrows and ranks them, and Tab and Shift-Tab move the active one, which Enter picks", async () => {
  const run = await text_session();
  await run.key("/");
  assert.deepEqual(run.last_ids(), [1, 2, 3, 4]);
  assert.equal(run.last().query, "");
  assert.equal(run.last().active, 1);
  assert.equal(run.last().typed, "");
  for (const char of "se") await run.key(char);
  assert.equal(run.last().query, "se");
  assert.deepEqual(run.last_ids(), [2, 3], "the ranking does not put the whole first word first");
  assert.equal(run.last().active, 2);
  await run.key("<Tab>", "Tab");
  assert.equal(run.last().active, 3);
  await run.key("<S-Tab>", "Tab");
  await run.key("<S-Tab>", "Tab");
  assert.equal(run.last().active, 3, "Shift-Tab did not go back round");
  const drawn = run.draws().length;
  await run.key("q");
  assert.equal(run.draws().length, drawn, "a key that matches nothing drew again");
  await run.key("<Enter>", "Enter");
  await flush();
  assert.deepEqual(run.picks(), [3]);
  assert.equal(run.session(), undefined);
});

test("text that leaves one match picks it at once, and Backspace on empty text goes back to the labels", async () => {
  const run = await text_session();
  await run.key("/");
  await run.key("<Backspace>", "Backspace");
  assert.equal(run.last().query, undefined);
  assert.deepEqual(run.last_ids(), [1, 2, 3, 4]);
  await run.key("<Tab>", "Tab");
  await run.key("<Space>", " ");
  assert.equal(run.last().query, undefined, "Tab or Space in label mode drew");
  await run.key("/");
  for (const char of "boo") await run.key(char);
  await flush();
  assert.deepEqual(run.picks(), [4]);
});

test("a background that restarts in text mode replays the kept keys and goes on where it was", async () => {
  const run = await text_session();
  await run.key("/");
  await run.key("s");
  await run.key("<Tab>", "Tab");
  const restarted = create_chrome_hints(run.deps);
  await restarted.handlers["chrome_hints.key"]({ session: run.number, seq: 10, key: "Enter", token: "<Enter>" });
  await flush();
  assert.deepEqual(run.picks(), [3]);
});

test("texts come in parts in any order, a bad part or one past the cap is dropped, and with no texts / stays a dropped key", async () => {
  const run = make();
  await run.hints.start(7);
  const number = run.session()!.session;
  await run.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0), row(2, 40, 0)]));
  await run.hints.handlers["chrome_hints.texts"](texts(number, [[2, "Two"]], 1, 2));
  await run.hints.handlers["chrome_hints.texts"](texts(number, [[1, "bad\u0000"]], 0, 2));
  await run.hints.handlers["chrome_hints.texts"](texts(number, [[1, "One"]], 0, MAX_CHROME_HINT_TEXT_PARTS + 1));
  await run.hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: "/", token: "/" });
  assert.equal(run.draws().length, 1, "text mode opened before every part of the texts came");
  await run.hints.handlers["chrome_hints.texts"](texts(number, [[1, "One"]], 0, 2));
  await run.hints.handlers["chrome_hints.key"]({ session: number, seq: 2, key: "/", token: "/" });
  assert.equal(run.draws().at(-1)!.args.query, "");
  await run.hints.handlers["chrome_hints.key"]({ session: number, seq: 3, key: "t" });
  await flush();
  assert.deepEqual(run.called.at(-1), { kind: "chrome_hints.pick", args: { session: number, id: 2 } }, "an older module's key did not type text");
});

test("the draws carry the key line while the setting is on, and a DevTools draw carries the same fields", async () => {
  const on = await text_session({ key_line: true });
  assert.ok(on.draws().every((draw) => draw.args.key_line === 1));
  const off = await text_session();
  assert.ok(off.draws().every((draw) => draw.args.key_line === undefined));
  const devtools = make({ key_line: true });
  await devtools.hints.handlers["devtools_hints.ask"]({ ask: 5 });
  const number = devtools.session()!.session;
  await devtools.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0), row(2, 40, 0)]));
  const [draw] = devtools.pushed.filter((sent) => sent.kind === "devtools_hints.draw");
  assert.equal(draw!.args.key_line, 1);
});

test("a hint session with a filter and a rapid flag sends them to the module, and a copy session reads the picks once after each pick", async () => {
  const { hints, called, session, yanks } = make();
  await hints.handlers["page_hints.want"]({ start: 90, keys: "; l", count: 0 });
  assert.deepEqual(called.at(-1)!.args, { session: session()!.session, start: 90, action: "follow", colors: "", filter: "links" });
  const copy = make();
  await copy.hints.handlers["page_hints.want"]({ start: 91, keys: "; y I", count: 0 });
  assert.deepEqual(copy.called.at(-1)!.args, { session: copy.session()!.session, start: 91, action: "yank", colors: "", filter: "images" });
  assert.ok(validate_message({ v: 1, id: "c2", kind: "page_hints.collect", args: copy.called.at(-1)!.args }, EXTENSION_TO_MODULE_KINDS).ok);
  const number = copy.session()!.session;
  await copy.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)]));
  await copy.hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: copy.session()!.labels![0]![1] });
  await flush();
  assert.deepEqual(copy.yanks, [number], "the pick of a copy did not ask for its address");
  assert.equal(copy.session(), undefined);
  assert.deepEqual(yanks, [], "a click session asked for an address");
});

test("a rapid session keeps its session after a pick, draws every label again and reads each copy pick", async () => {
  const { hints, called, session, yanks, draws, shown } = make();
  await hints.handlers["page_hints.want"]({ start: 92, keys: "; Y", count: 0 });
  assert.equal(called.at(-1)!.args.rapid, 1);
  const number = session()!.session;
  const ten = Array.from({ length: 10 }, (_, index) => row(index + 1, index * 30, 0));
  await hints.handlers["chrome_hints.targets"](targets(number, ten));
  const labels = session()!.labels!;
  const long = labels.find(([, label]) => label.length === 2)!;
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: long[1][0]! });
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 2, key: long[1][1]! });
  await flush();
  assert.deepEqual(called.at(-1), { kind: "chrome_hints.pick", args: { session: number, id: long[0] } });
  assert.ok(session(), "a rapid pick ended the session");
  assert.deepEqual(session()!.tokens, []);
  assert.deepEqual(yanks, [number]);
  const last = draws().at(-1)!;
  assert.equal(shown(last.args.gen as number).length, labels.length, "the labels did not all come back");
  assert.equal(last.args.typed, "");
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 3, key: labels[0]![1][0]! });
  assert.ok(session()!.tokens.length === 1 || called.filter((call) => call.kind === "chrome_hints.pick").length === 2, "the next key did nothing");
});

const toggling_actions: ChromeHintDeps["page_action"] = async (keys) =>
  keys === "; t" ? { ok: true, action: "background", rapid_toggle: true } : keys === "; Y" ? { ok: true, action: "yank", filter: "links", rapid: true, rapid_toggle: true } : keys === "f" ? { ok: true, action: "follow", rapid_toggle: true } : { ok: false, problem: "no" };

test("Space turns rapid on in a session of a rapid action, each pick says whether the session stays, and the key line follows", async () => {
  const { hints, called, session, draws } = make({ page_action: toggling_actions, key_line: true });
  await hints.handlers["page_hints.want"]({ start: 120, keys: "; t", count: 0 });
  assert.equal(called.at(-1)!.args.rapid, 1, "the module needs rapid at the collect so a page in a content process keeps its session");
  const number = session()!.session;
  const four = Array.from({ length: 4 }, (_, index) => row(index + 1, index * 30, 0));
  await hints.handlers["chrome_hints.targets"](targets(number, four));
  assert.ok(draws().every((draw) => draw.args.rapid === 0), "the first draw shows Space: rapid");
  const labels = session()!.labels!;
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: " ", token: "<Space>" });
  assert.equal(draws().at(-1)!.args.rapid, 1);
  assert.equal(draws().at(-1)!.args.typed, "");
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 2, key: labels[0]![1], token: labels[0]![1] });
  await flush();
  assert.deepEqual(called.at(-1), { kind: "chrome_hints.pick", args: { session: number, id: labels[0]![0], rapid: 1 } });
  assert.ok(session(), "a pick of a rapid session ended it");
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 3, key: " ", token: "<Space>" });
  assert.equal(draws().at(-1)!.args.rapid, 0);
  await hints.handlers["chrome_hints.key"]({ session: number, seq: 4, key: labels[1]![1], token: labels[1]![1] });
  await flush();
  assert.deepEqual(called.at(-1), { kind: "chrome_hints.pick", args: { session: number, id: labels[1]![0], rapid: 0 } });
  assert.equal(session(), undefined, "a pick after Space turned rapid off kept the session");
});

test("Space keeps what was typed, turns a rapid start off, and does nothing where the action has no rapid form", async () => {
  const started = make({ page_action: toggling_actions });
  await started.hints.handlers["page_hints.want"]({ start: 121, keys: "; Y", count: 0 });
  const number = started.session()!.session;
  await started.hints.handlers["chrome_hints.targets"](targets(number, Array.from({ length: 30 }, (_, index) => row(index + 1, index * 30, 0))));
  const labels = started.session()!.labels!;
  const long = labels.find(([, label]) => label.length === 2)!;
  await started.hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: long[1][0]!, token: long[1][0]! });
  await started.hints.handlers["chrome_hints.key"]({ session: number, seq: 2, key: " ", token: "<Space>" });
  assert.equal(started.draws().at(-1)!.args.rapid, 0, "a rapid start turned off");
  assert.equal(started.draws().at(-1)!.args.typed, long[1][0]!.toLowerCase(), "Space dropped the typed letter");
  await started.hints.handlers["chrome_hints.key"]({ session: number, seq: 3, key: long[1][1]!, token: long[1][1]! });
  await flush();
  assert.equal(started.called.at(-1)!.args.rapid, 0);
  assert.equal(started.session(), undefined);

  const click = make({ page_action: toggling_actions });
  await click.hints.handlers["page_hints.want"]({ start: 122, keys: "f", count: 0 });
  assert.equal(click.called.at(-1)!.args.rapid, undefined, "a click session asked for rapid");
  const click_number = click.session()!.session;
  await click.hints.handlers["chrome_hints.targets"](targets(click_number, [row(1, 0, 0), row(2, 30, 0)]));
  const before = click.draws().length;
  await click.hints.handlers["chrome_hints.key"]({ session: click_number, seq: 1, key: " ", token: "<Space>" });
  assert.equal(click.draws().length, before, "Space drew in a session with no rapid form");
  assert.ok(click.draws().every((draw) => draw.args.rapid === undefined));

  const older = make({ page_action: async () => ({ ok: true, action: "tab" }) });
  await older.hints.handlers["page_hints.want"]({ start: 123, keys: "; t", count: 0 });
  assert.equal(older.called.at(-1)!.args.rapid, undefined, "a module without rt got rapid");
  const older_number = older.session()!.session;
  await older.hints.handlers["chrome_hints.targets"](targets(older_number, [row(1, 0, 0), row(2, 30, 0)]));
  await older.hints.handlers["chrome_hints.key"]({ session: older_number, seq: 1, key: " ", token: "<Space>" });
  await older.hints.handlers["chrome_hints.key"]({ session: older_number, seq: 2, key: older.session()!.labels![0]![1], token: older.session()!.labels![0]![1] });
  await flush();
  assert.deepEqual(older.called.at(-1)!.args, { session: older_number, id: older.called.at(-1)!.args.id }, "a module without rt got the rapid field");
});

test("a copy session reads the picks from the tab it started on, and a rapid session stays quiet when a quicker read took the list", async () => {
  const run = make();
  await run.hints.handlers["page_hints.want"]({ start: 93, keys: "; y I", count: 0 });
  assert.equal((run.session() as { tab_id?: number }).tab_id, 55);
  const number = run.session()!.session;
  await run.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)]));
  await run.hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: run.session()!.labels![0]![1] });
  await flush();
  assert.deepEqual(run.tabs_read, [55]);

  for (const [keys, quiet] of [["; Y", true], ["; y I", false]] as const) {
    const lost = make({ yank_result: { ok: false, error: "Nothing was picked" } });
    await lost.hints.handlers["page_hints.want"]({ start: 94, keys, count: 0 });
    const id = lost.session()!.session;
    await lost.hints.handlers["chrome_hints.targets"](targets(id, [row(1, 0, 0)]));
    await lost.hints.handlers["chrome_hints.key"]({ session: id, seq: 1, key: lost.session()!.labels![0]![1] });
    await flush();
    assert.deepEqual(lost.notes, quiet ? [] : ["Nothing was picked"], keys);
  }
});

test("a worked text copy of the module shows a fixed notice for its action (the picture copy too), a failed one shows the module's error, and no copy is read from the module", async () => {
  const copy_action = (action: string): ChromeHintDeps["page_action"] => async () => ({ ok: true, action: action as never, filter: action === "copy_image" ? "images" : "every" });
  for (const [action, notice] of [["copy_text", "Copied text"], ["copy_html", "Copied HTML"], ["copy_selector", "Copied selector"], ["copy_image", "Copied image"]] as const) {
    const worked = make({ page_action: copy_action(action) });
    await worked.hints.handlers["page_hints.want"]({ start: 200, keys: "; y t", count: 0 });
    const number = worked.session()!.session;
    await worked.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)]));
    await worked.hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: worked.session()!.labels![0]![1] });
    await flush();
    assert.deepEqual(worked.notes, [notice], action);
    assert.deepEqual(worked.kinds, ["success"], `${action} notice is not a success toast`);
    assert.deepEqual(worked.yanks, [], `${action} asked the module for an address`);

    const failed = make({ page_action: copy_action(action), pick: { ok: false, error: "There is nothing to copy" } });
    await failed.hints.handlers["page_hints.want"]({ start: 201, keys: "; y t", count: 0 });
    const other = failed.session()!.session;
    await failed.hints.handlers["chrome_hints.targets"](targets(other, [row(1, 0, 0)]));
    await failed.hints.handlers["chrome_hints.key"]({ session: other, seq: 1, key: failed.session()!.labels![0]![1] });
    await flush();
    assert.deepEqual(failed.notes, ["There is nothing to copy"], action);
    assert.deepEqual(failed.kinds, [undefined], `${action} error is not an error toast`);
  }
});

test("a grab's source pick starts the target pass on the token it answers with, and an answer that is no token starts nothing", async () => {
  const grab_action: ChromeHintDeps["page_action"] = async () => ({ ok: true, action: "grab", filter: "draggable" });
  const pick_source = async (value: unknown) => {
    const run = make({ page_action: grab_action, pick: { ok: true, value } as never });
    await run.hints.handlers["page_hints.want"]({ start: 300, keys: "; g g", count: 0 });
    const number = run.session()!.session;
    await run.hints.handlers["chrome_hints.targets"](targets(number, [row(1, 0, 0)]));
    await run.hints.handlers["chrome_hints.key"]({ session: number, seq: 1, key: run.session()!.labels![0]![1] });
    await flush();
    await flush();
    return { run, collects: run.called.filter((sent) => sent.kind === "page_hints.collect").map(({ args }) => ({ start: args.start, action: args.action, filter: args.filter })) };
  };
  const chained = await pick_source("4242");
  assert.deepEqual(chained.collects, [{ start: 300, action: "grab", filter: "draggable" }, { start: 4242, action: "grab", filter: "drop" }]);
  assert.deepEqual(chained.run.notes, []);
  for (const value of [undefined, "", "0", "-3", "12a", "1e3", "99999999999", " 7", JSON.stringify({ start: 7 })]) {
    const { run, collects } = await pick_source(value);
    assert.equal(collects.length, 1, `the answer ${String(value)} started a target pass`);
    assert.deepEqual(run.notes, ["The grab did not start"], String(value));
  }
});

test("an item list pick with one list picks it at once with no label, and two lists get labels as any page session", async () => {
  const page_action: ChromeHintDeps["page_action"] = async () => ({ ok: true, action: "item", filter: "lists" });
  const one = make({ page_action });
  await one.hints.handlers["page_hints.want"]({ start: 90, keys: "I", count: 0 });
  const session = one.session()!.session;
  assert.deepEqual(one.called.at(-1)!.args, { session, start: 90, action: "item", colors: "", filter: "lists" });
  await one.hints.handlers["chrome_hints.targets"](targets(session, [row(4, 10, 10)]));
  await flush();
  assert.deepEqual(one.draws(), [], "a lone list was drawn");
  assert.deepEqual(one.called.at(-1), { kind: "chrome_hints.pick", args: { session, id: 4 } });
  assert.equal(one.session(), undefined, "the session stayed after the pick");

  const two = make({ page_action });
  await two.hints.handlers["page_hints.want"]({ start: 91, keys: "I", count: 0 });
  await two.hints.handlers["chrome_hints.targets"](targets(two.session()!.session, [row(4, 10, 10), row(5, 10, 300)]));
  await flush();
  assert.equal(two.draws().length, 1);
  assert.ok(!two.called.some((sent) => sent.kind === "chrome_hints.pick"));
});

// ---- A second read of the targets: `r` (`chrome_hints.reload`) and the late read after a rapid pick.

const page_session = async (options: Parameters<typeof make>[0] = {}, keys = "; Y") => {
  const run = make({ module_reloads: true, ...options });
  await run.hints.handlers["page_hints.want"]({ start: 1, keys, count: 0 });
  const number = run.session()!.session;
  let seq = 0;
  const key = async (token: string, read = 0) => {
    await run.hints.handlers["chrome_hints.key"]({ session: number, seq: ++seq, key: token, token, ...(read > 0 && { read }) });
    await flush();
  };
  const send_targets = (rows: TargetRow[], read?: number, part = 0, parts = 1) => run.hints.handlers["chrome_hints.targets"]({ ...targets(number, rows, part, parts), ...(read !== undefined && { read }) });
  const send_texts = (rows: [number, string][], read?: number) => run.hints.handlers["chrome_hints.texts"]({ ...texts(number, rows), ...(read !== undefined && { read }) });
  const last_draw = () => run.draws().at(-1)!.args;
  const drawn = () => Object.fromEntries(JSON.parse(last_draw().labels as string) as LabelRow[]);
  const reloads = () => run.called.filter((sent) => sent.kind === "chrome_hints.reload").map((sent) => sent.args);
  const picks = () => run.called.filter((sent) => sent.kind === "chrome_hints.pick").map((sent) => sent.args.id);
  await send_targets([row(1, 0, 0), row(2, 40, 0), row(3, 80, 0)]);
  return { ...run, number, key, send_targets, send_texts, last_draw, drawn, reloads, picks };
};

test("r asks the module for the next read, and its targets get new labels in reading order, as on a page", async () => {
  const run = await page_session();
  assert.equal(run.last_draw().reload, 1);
  assert.equal("read" in run.last_draw(), false, "a draw of the first read names a read");
  await run.key("r");
  assert.deepEqual(run.reloads(), [{ session: run.number, read: 1 }]);
  assert.ok(validate_message({ v: 1, id: "r1", kind: "chrome_hints.reload", args: run.reloads()[0]! }, EXTENSION_TO_MODULE_KINDS).ok);
  await run.send_targets([row(2, 0, 0), row(9, 40, 0), row(3, 80, 0)], 1);
  assert.deepEqual(run.drawn(), { 2: "a", 9: "s", 3: "d" }, "r keeps no label");
  assert.equal(run.last_draw().read, 1);
  await run.key("s", 1);
  assert.deepEqual(run.picks(), [9]);
  // The read counter goes on in the same session.
  await run.key("r", 1);
  assert.deepEqual(run.reloads().at(-1), { session: run.number, read: 2 });
});

test("r does nothing with text typed, with r in hint_letters, or on a module without the feature, and a refused reload tells the user", async () => {
  const typed = await page_session();
  await typed.send_texts([[1, "one"], [2, "two"], [3, "three"]]);
  await typed.key("/");
  await typed.key("r");
  assert.deepEqual(typed.reloads(), []);

  const lettered = await page_session({ letters: ["a", "r", "s", "d"] });
  assert.equal("reload" in lettered.last_draw(), false);
  await lettered.key("r");
  assert.deepEqual([lettered.reloads(), lettered.picks()], [[], [2]], "r is a label letter there");
  const spare = await page_session({ letters: ["a", "s", "d", "r"] });
  await spare.key("r");
  assert.deepEqual(spare.reloads(), [], "r read the page again while hint_letters holds it");

  const older = await page_session({ module_reloads: false });
  assert.equal("reload" in older.last_draw(), false);
  await older.key("r");
  assert.deepEqual(older.reloads(), []);

  const refused = await page_session({ reload: { ok: false, error: "Nothing to hint here" } });
  await refused.key("r");
  assert.deepEqual(refused.notes, ["Nothing to hint here"]);
  const declined = await page_session({ reload: { ok: true, value: "none" } });
  await declined.key("r");
  assert.deepEqual(declined.notes, []);
});

const devtools_session = async (options: Parameters<typeof make>[0] = {}) => {
  const run = make({ module_reloads: true, ...options });
  await run.hints.handlers["devtools_hints.ask"]({ ask: 77 });
  const number = run.session()!.session;
  const send_targets = (rows: TargetRow[], read?: number) => run.hints.handlers["chrome_hints.targets"]({ ...targets(number, rows), ...(read !== undefined && { read }) });
  let seq = 0;
  const key = async (token: string, read?: number) => {
    await run.hints.handlers["chrome_hints.key"]({ session: number, seq: ++seq, key: token, token, ...(read !== undefined && { read }) });
    await flush();
  };
  const last_draw = () => run.pushed.filter((sent) => sent.kind === "devtools_hints.draw").at(-1)!.args;
  const drawn = () => Object.fromEntries(JSON.parse(last_draw().labels as string) as LabelRow[]);
  const calls = (verb: string) => run.called.filter((sent) => sent.kind.endsWith(`.${verb}`));
  await send_targets([row(1, 0, 0), row(2, 40, 0)]);
  return { ...run, number, send_targets, key, last_draw, drawn, calls };
};

test("r in a DevTools session asks on its own kind, the read gets new labels, and its draw names the read", async () => {
  const run = await devtools_session();
  assert.equal(run.last_draw().reload, 1);
  assert.equal("read" in run.last_draw(), false);
  await run.key("r", 0);
  assert.deepEqual(run.calls("reload"), [{ kind: "devtools_hints.reload", args: { session: run.number, read: 1 } }]);
  assert.ok(validate_message({ v: 1, id: "r1", kind: "devtools_hints.reload", args: run.calls("reload")[0]!.args }, EXTENSION_TO_MODULE_KINDS).ok);
  await run.send_targets([row(2, 0, 0), row(9, 40, 0)], 1);
  assert.deepEqual(run.drawn(), { 2: "a", 9: "s" });
  assert.equal(run.last_draw().read, 1);
  await run.key("a", 1);
  assert.deepEqual(run.calls("pick").map((sent) => sent.args.id), [2]);
});

test("a lost draw in a DevTools session leaves the key to the labels before", async () => {
  const run = await devtools_session();
  await run.key("r", 0);
  await run.send_targets([row(2, 0, 0), row(9, 40, 0)], 1);
  await run.key("a", 0);
  assert.deepEqual(run.calls("pick").map((sent) => sent.args.id), [1]);
});

test("r in a DevTools session sends nothing to a module whose DevTools code does not read again, to one with no reload, and while r is a hint letter", async () => {
  for (const [what, options, read] of [
    ["keys that name no read", {}, undefined],
    ["no hint_reload", { module_reloads: false }, 0],
    ["r in hint_letters", { letters: ["a", "s", "r"] }, 0],
  ] as const) {
    const run = await devtools_session(options);
    await run.key("r", read);
    assert.deepEqual(run.calls("reload"), [], what);
    assert.deepEqual(run.notes, [], what);
    assert.ok(run.session(), what);
  }
});

test("a refused reload in DevTools tells the user", async () => {
  const run = await devtools_session({ reload: { ok: false, error: "The focus left DevTools" } });
  await run.key("r", 0);
  assert.deepEqual(run.notes, ["The focus left DevTools"]);
});

test("a late read keeps the label of each target that stays and gives a new target none that showed", async () => {
  const run = await page_session();
  await run.key("a");
  assert.deepEqual(run.picks(), [1]);
  await run.send_targets([row(4, 0, 0), row(2, 40, 0), row(3, 80, 0)], 1);
  const drawn = run.drawn();
  assert.equal(drawn[2], "s");
  assert.equal(drawn[3], "d");
  assert.ok(!["a", "s", "d"].includes(drawn[4]!), "a new target took a label that showed");
  assert.ok(run.session(), "the rapid session ended");
  await run.key(drawn[4]!, 1);
  assert.deepEqual(run.picks(), [1, 4]);
});

test("a read in parts shows once it is whole, and a stale read, one of another session and a part that disagrees on the count show nothing", async () => {
  const run = await page_session();
  const gen = () => run.last_draw().gen;
  const before = gen();
  await run.send_targets([row(4, 0, 0)], 2, 0, 2);
  await run.send_targets([row(7, 0, 0)], 2, 1, 3);
  await run.send_targets([row(8, 0, 0)], 1);
  await run.hints.handlers["chrome_hints.targets"]({ ...targets(run.number + 1, [row(8, 0, 0)]), read: 3 });
  for (const read of [0, -1, 1.5, "3"]) await run.hints.handlers["chrome_hints.targets"]({ ...targets(run.number, [row(8, 0, 0)]), read } as never);
  assert.equal(gen(), before, "half a read, a stale one or one with no read number drew");
  await run.send_targets([row(2, 40, 0)], 2, 1, 2);
  assert.deepEqual(Object.keys(run.drawn()), ["2", "4"]);
  const whole = gen();
  await run.send_targets([row(8, 0, 0)], 2);
  await run.send_targets([row(8, 0, 0)], 1);
  assert.equal(gen(), whole, "a read that already showed, or an older one, drew again");
  await run.send_targets([], 3);
  assert.equal(gen(), whole, "a read with no targets left nothing to type");

  await run.hints.handlers["chrome_hints.end"]({ session: run.number });
  await run.send_targets([row(8, 0, 0)], 4);
  assert.equal(gen(), whole, "a read for a closed session drew");
});

test("a late read that comes with a label half typed is dropped", async () => {
  const run = await page_session({ letters: ["a", "s"] });
  const half = run.session()!.labels!.find(([, label]) => label.length === 2)!;
  await run.key(half[1][0]!);
  const before = run.last_draw().gen;
  await run.send_targets([row(4, 0, 0), row(5, 40, 0)], 1);
  assert.equal(run.last_draw().gen, before);
  await run.key(half[1][1]!);
  assert.deepEqual(run.picks(), [half[0]]);
});

test("a key typed at the old labels while a read is under way picks what it named, and the read's labels go", async () => {
  const run = await page_session();
  await run.key("r");
  await run.send_targets([row(2, 0, 0), row(3, 40, 0), row(9, 80, 0)], 1);
  assert.equal(run.drawn()[2], "a");
  // The module had not drawn the read yet, so its key names the read before.
  await run.key("a");
  assert.deepEqual(run.picks(), [1], "the key picked by labels the user never saw");
  assert.equal("read" in run.last_draw(), false);
  assert.deepEqual(run.drawn(), { 1: "a", 2: "s", 3: "d" });
  await run.key("r");
  assert.deepEqual(run.reloads().map((args) => args.read), [1, 2]);
});

test("a lost draw of a read leaves the module at the old labels, and the next key goes by them, half typed labels too", async () => {
  const run = await page_session({ letters: ["a", "s"] });
  const half = run.session()!.labels!.find(([, label]) => label.length === 2)!;
  await run.key("r");
  await run.send_targets([row(7, 0, 0), row(8, 40, 0)], 1);
  await run.key(half[1][0]!);
  assert.deepEqual([run.picks(), run.session()!.tokens], [[], [half[1][0]]]);
  await run.key(half[1][1]!);
  assert.deepEqual(run.picks(), [half[0]]);
});

test("a key of a read the extension does not know ends the session in the module too, since no later key could be read", async () => {
  const run = await page_session();
  await run.key("a", 5);
  assert.deepEqual(run.picks(), []);
  assert.equal(run.session(), undefined);
  assert.deepEqual(run.pushed.at(-1), { kind: "chrome_hints.clear", args: { session: run.number } });
});

test("late reads in a row never give a label that starts one that showed, also two reads before", async () => {
  const run = await page_session({ letters: ["a", "s"] });
  const [aa, as] = [run.session()!.labels!.find(([, label]) => label === "aa")!, run.session()!.labels!.find(([, label]) => label === "as")!];
  assert.ok(aa && as);
  await run.send_targets([row(aa[0], 0, 0), row(20, 40, 0)], 1);
  const seen = new Set([...run.session()!.labels!, ...[aa, as]].map(([, label]) => label).concat(Object.values(run.drawn())));
  let read = 1;
  for (const rows of [[row(aa[0], 0, 0)], [row(30, 0, 0), row(aa[0], 40, 0)], [row(31, 0, 0)], [row(32, 0, 0), row(33, 40, 0)]]) {
    await run.send_targets(rows, ++read);
    const drawn = Object.values(run.drawn());
    for (const label of drawn) assert.ok([...seen].every((shown) => shown === label || !shown.startsWith(label)), `${label} starts one of ${[...seen].join(" ")}`);
    if (rows.some(([id]) => id === aa[0])) assert.equal(run.drawn()[aa[0]], "aa", "a target that stays lost its label");
    drawn.forEach((label) => seen.add(label));
  }
});

test("a lost draw of a read brings back the list of labels that showed, so a later read gives none that starts one", async () => {
  const run = await page_session({ letters: ["a", "s"] });
  const single = run.session()!.labels!.find(([, label]) => label.length === 1)!;
  const longer = run.session()!.labels!.map(([, label]) => label).filter((label) => label.length === 2);
  await run.send_targets([row(single[0], 0, 0)], 1);
  await run.key("r", 1);
  await run.send_targets([row(20, 0, 0)], 2);
  // The draw of read 2 was lost: the module still shows read 1.
  await run.key(single[1], 1);
  assert.deepEqual(run.picks(), [single[0]]);
  await run.send_targets([row(single[0], 0, 0), row(30, 40, 0)], 3);
  assert.equal(run.drawn()[single[0]], single[1]);
  const added = run.drawn()[30]!;
  assert.ok(longer.every((label) => label === added || !label.startsWith(added)), `${added} starts one of ${longer.join(" ")}`);
});

test("a lost draw of a read brings back the texts of the labels that show, and a read with no text leaves none", async () => {
  const lost = await page_session();
  await lost.send_texts([[1, "one"], [2, "two"], [3, "three"]]);
  await lost.key("r");
  await lost.send_targets([row(1, 0, 0), row(2, 40, 0)], 1);
  await lost.send_texts([[1, "quince"], [2, "two"]], 1);
  await lost.key("/");
  await lost.key("q");
  assert.deepEqual(lost.picks(), [], "the text of a read that never showed matched");
  await lost.key("n");
  assert.deepEqual(lost.picks(), [1]);

  const bare = await page_session();
  await bare.send_texts([[1, "one"], [2, "two"], [3, "three"]]);
  await bare.key("r");
  await bare.send_targets([row(1, 0, 0), row(2, 40, 0)], 1);
  await bare.send_texts([], 1);
  await bare.key("/", 1);
  assert.deepEqual(bare.session()!.tokens, [], "text mode opened on texts that are gone");
});

test("a key after r drops the asked read, so its targets keep the old labels where the module sends them all the same", async () => {
  const run = await page_session();
  await run.key("r");
  await run.key("a");
  await run.send_targets([row(3, 0, 0), row(2, 40, 0), row(4, 80, 0)], 1);
  assert.equal(run.drawn()[2], "s", "a read nobody asked for any more gave new labels");
  assert.equal(run.drawn()[3], "d");
});

test("two quick r ask for two reads, and only the last one shows", async () => {
  const run = await page_session();
  await run.key("r");
  await run.key("r");
  assert.deepEqual(run.reloads().map((args) => args.read), [1, 2]);
  const before = run.last_draw().gen;
  await run.send_targets([row(8, 0, 0)], 1);
  assert.equal(run.last_draw().gen, before);
  await run.send_targets([row(9, 0, 0), row(2, 40, 0)], 2);
  assert.deepEqual(run.drawn(), { 9: "a", 2: "s" });
});

test("a read's texts replace those before, and texts of another read change nothing", async () => {
  const run = await page_session();
  await run.send_texts([[1, "apple"], [2, "banana"], [3, "cherry"]]);
  await run.key("r");
  await run.send_targets([row(2, 0, 0), row(3, 40, 0), row(9, 80, 0)], 1);
  await run.send_texts([[2, "stale"]], 2);
  await run.send_texts([[2, "stale"]]);
  await run.send_texts([[2, "banana split"], [9, "quince"]], 1);
  await run.key("/", 1);
  await run.key("q", 1);
  assert.deepEqual(run.picks(), [9]);
  await run.key("/", 1);
  await run.key("h", 1);
  assert.deepEqual(run.picks(), [9], "a target with no text now still matched its old text");
});

test("the texts before a read come back with its labels", async () => {
  const run = await page_session();
  await run.send_texts([[1, "apple"], [2, "banana"], [3, "cherry"]]);
  await run.key("r");
  await run.send_targets([row(9, 80, 0), row(2, 0, 0)], 1);
  await run.send_texts([[9, "quince"]], 1);
  await run.key("/");
  await run.key("p");
  await run.key("p");
  assert.deepEqual(run.picks(), [1]);
});

test("a background that restarts between r and its read draws the read", async () => {
  const run = await page_session();
  await run.key("r");
  const restarted = create_chrome_hints(run.deps);
  await restarted.handlers["chrome_hints.targets"]({ ...targets(run.number, [row(9, 0, 0), row(2, 40, 0)]), read: 1 });
  assert.deepEqual(run.drawn(), { 9: "a", 2: "s" });
});

// ---- The leading rows of a read (`first`): the controls of a woken media player take the shortest labels.

test("the first rows keep the order they were sent in and take the shortest labels, and the rest follow in reading order", async () => {
  const { hints, session, shown } = make();
  await hints.start(7);
  const number = session()!.session;
  // The link sits above the play button in reading order. The module says the play button leads.
  await hints.handlers["chrome_hints.targets"]({ ...targets(number, [row(5, 200, 100), row(4, 20, 100), row(2, 300, 0), row(3, 10, 0)]), first: 2 });
  assert.deepEqual(shown(1), [[5, "a"], [4, "s"], [3, "d"], [2, "f"]]);
});

test("a first across parts is read from part 0 in any order, and the leading rows run over the parts in order", async () => {
  const { hints, session, shown } = make();
  await hints.start(7);
  const number = session()!.session;
  await hints.handlers["chrome_hints.targets"]({ ...targets(number, [row(8, 0, 90)], 1, 2), first: 2 });
  await hints.handlers["chrome_hints.targets"]({ ...targets(number, [row(9, 500, 400), row(7, 0, 0)], 0, 2), first: 2 });
  assert.deepEqual(shown(1), [[9, "a"], [7, "s"], [8, "d"]]);
});

test("a first that is missing, negative, fractional, text or past the rows is ignored, and a read of another session's first changes nothing", async () => {
  for (const first of [undefined, -1, 1.5, "1", null, 4, 2 ** 31, Number.NaN]) {
    const { hints, session, shown } = make();
    await hints.start(7);
    const number = session()!.session;
    await hints.handlers["chrome_hints.targets"]({ ...targets(number, [row(5, 200, 100), row(4, 20, 100), row(3, 10, 0)]), ...(first !== undefined && { first: first as number }) });
    assert.deepEqual(shown(1), [[3, "a"], [4, "s"], [5, "d"]], `first ${String(first)} reordered the labels`);
  }
  assert.deepEqual(ranked_order([row(2, 0, 50), row(1, 0, 0)], 2).map(([id]) => id), [2, 1]);
  assert.deepEqual(ranked_order([row(2, 0, 50), row(1, 0, 0)], 0).map(([id]) => id), [1, 2]);
  assert.deepEqual(ranked_order([], 0), []);
  // A part other than the first cannot set it.
  const { hints, session, shown } = make();
  await hints.start(7);
  const number = session()!.session;
  await hints.handlers["chrome_hints.targets"]({ ...targets(number, [row(4, 0, 90)], 1, 2), first: 1 });
  await hints.handlers["chrome_hints.targets"](targets(number, [row(3, 0, 0)], 0, 2));
  assert.deepEqual(shown(1), [[3, "a"], [4, "s"]]);
  // The first of one start does not carry to a session that starts after it.
  await hints.start(7);
  const again = session()!.session;
  await hints.handlers["chrome_hints.targets"](targets(again, [row(2, 0, 50), row(1, 0, 0)]));
  assert.deepEqual(shown(1).slice(-2), [[1, "a"], [2, "s"]]);
});

test("a read with a first labels its leading rows first and keeps the labels of targets that stay", async () => {
  const run = await page_session();
  await run.key("r");
  await run.hints.handlers["chrome_hints.targets"]({ ...targets(run.number, [row(3, 80, 100), row(1, 0, 0), row(2, 40, 0)]), read: 1, first: 1 });
  assert.deepEqual(run.drawn(), { 3: "a", 1: "s", 2: "d" }, "the leading row did not take the first label");
  // A late read after the start keeps the labels that stay: only the new target gets one.
  await run.hints.handlers["chrome_hints.targets"]({ ...targets(run.number, [row(4, 150, 100), row(3, 80, 100), row(1, 0, 0), row(2, 40, 0)]), read: 2, first: 2 });
  assert.equal(run.drawn()[3], "a", "a late read moved a label that stayed");
});

test("an end that says the late read was empty tells the user there is nothing to hint, and a plain end tells nothing", async () => {
  const quiet = make({ module_reloads: true });
  await quiet.hints.start(7);
  await quiet.hints.handlers["chrome_hints.end"]({ session: quiet.session()!.session });
  assert.deepEqual(quiet.notes, []);
  const empty = make({ module_reloads: true });
  await empty.hints.start(7);
  await empty.hints.handlers["chrome_hints.targets"](targets(empty.session()!.session, []));
  await empty.hints.handlers["chrome_hints.end"]({ session: empty.session()!.session, empty: 1 });
  assert.deepEqual(empty.notes, ["Nothing to hint here"]);
  assert.equal(empty.session(), undefined);
  // An end for another session says nothing.
  const other = make({ module_reloads: true });
  await other.hints.start(7);
  await other.hints.handlers["chrome_hints.end"]({ session: 1, empty: 1 });
  assert.deepEqual(other.notes, []);
});

test("a start with no target draws nothing, and its late read labels the controls that came, leading ones first", async () => {
  const empty = make({ module_reloads: true });
  await empty.hints.start(7);
  const number = empty.session()!.session;
  await empty.hints.handlers["chrome_hints.targets"](targets(number, []));
  assert.deepEqual(empty.session()!.labels, []);
  assert.deepEqual(empty.draws(), [], "an empty draw ends the session in the module");
  await empty.hints.handlers["chrome_hints.targets"]({ ...targets(number, [row(5, 200, 100), row(4, 20, 100), row(3, 10, 0)]), read: 1, first: 2 });
  assert.deepEqual(Object.fromEntries(JSON.parse(empty.draws().at(-1)!.args.labels as string) as LabelRow[]), { 5: "a", 4: "s", 3: "d" });
});
