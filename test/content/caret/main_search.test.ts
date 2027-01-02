import assert from "node:assert/strict";
import { test } from "node:test";

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;
type FakeRange = { startContainer: unknown; startOffset: number; endContainer: unknown; endOffset: number };

const PAGE_TEXT = "xx yy bz";
const MATCH_AT = PAGE_TEXT.indexOf("bz");
// A regex, so the scan goes to the background, where the test holds its answer.
const QUERY = "b.";

// The real bundle entry on a page of one text node. The host stands in for content.js, and `answer` lets the held messages of a type go.
async function start_bundle() {
  const waiting: { type: string; release: () => void }[] & { released?: boolean } = [];
  const held_types = new Set(["find_scan"]);
  const handlers = new Map<string, Handler>();
  const sinks = new Map<string, { enter?: () => void; exit: (to: string) => void }>();
  const asked: { take: (target?: unknown, focus?: () => void) => void; done: () => void }[] = [];
  const facts = { mode: "normal", focused: null as unknown, store_fails: false };
  const highlights = new Map<string, FakeRange[]>();

  const make_range = () => {
    const range = { startContainer: undefined as unknown, startOffset: 0, endContainer: undefined as unknown, endOffset: 0, setStart: (node: unknown, offset: number) => Object.assign(range, { startContainer: node, startOffset: offset }), setEnd: (node: unknown, offset: number) => Object.assign(range, { endContainer: node, endOffset: offset }), selectNodeContents: () => {}, getBoundingClientRect: () => ({ height: 0 }), collapsed: false };
    return range;
  };
  let ranges: FakeRange[] = [];
  const selection = {
    get rangeCount() { return ranges.length; },
    get isCollapsed() { return ranges.length === 0; },
    get anchorNode() { return ranges[0]?.startContainer; },
    get anchorOffset() { return ranges[0]?.startOffset; },
    get focusNode() { return ranges[0]?.endContainer; },
    get focusOffset() { return ranges[0]?.endOffset; },
    getRangeAt: (index: number) => ranges[index],
    removeAllRanges: () => void (ranges = []),
    addRange: (range: FakeRange) => void ranges.push(range),
  };
  const view = Object.assign(new EventTarget(), {
    innerHeight: 600,
    innerWidth: 800,
    frameElement: null,
    getComputedStyle: () => ({ display: "block", visibility: "visible", whiteSpace: "normal" }),
    CSSStyleSheet: class { replaceSync() {} },
    CSS: { highlights },
    Highlight: class extends Array<FakeRange> {},
  });
  const body = { nodeType: 1, tagName: "BODY", localName: "body", isContentEditable: false, shadowRoot: null, childNodes: [] as unknown[] };
  const page_document = { nodeType: 9, defaultView: view, body, documentElement: {}, adoptedStyleSheets: [], createRange: make_range, getSelection: () => selection };
  const text_node = { nodeType: 3, data: PAGE_TEXT, length: PAGE_TEXT.length, ownerDocument: page_document, parentNode: body, parentElement: body, getRootNode: () => page_document };
  Object.assign(body, { ownerDocument: page_document, childNodes: [text_node], scrollHeight: 0, clientHeight: 0 });

  const set_mode = (next: string) => {
    const left = facts.mode;
    facts.mode = next;
    sinks.get(left)?.exit(next);
    sinks.get(next)?.enter?.();
  };
  const host = {
    register_handler_: (id: string, handler: Handler) => void handlers.set(id, handler),
    register_sink_: (mode: string, sink: never) => void sinks.set(mode, sink),
    get_mode: () => facts.mode,
    set_mode_: set_mode,
    focused_: () => facts.focused,
    pressed_keys_: () => 0,
    show_toast_: () => {},
    match_target_: undefined as (() => unknown) | undefined,
    run_command_: (id: string, _bundle: string, args: Args) =>
      new Promise((resolve) => {
        if (id === "cmdline.open") set_mode("cmdline");
        if (id === "hint.target") asked.push({ take: args.take as never, done: () => resolve({ ok: true }) });
      }),
  };
  Object.assign(view, { desertfox_host: host });
  const replies: Record<string, unknown> = { find_scan: { ok: true, from: [MATCH_AT], to: [MATCH_AT + 2] } };
  Object.assign(globalThis, {
    window: view,
    document: page_document,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
    CSS: view.CSS,
    Highlight: view.Highlight,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    browser: {
      runtime: { sendMessage: ({ type }: { type: string }) => new Promise((resolve, reject) => (held_types.has(type) ? waiting.push({ type, release: () => (facts.store_fails && type === "register_write" ? reject(new Error("no store")) : resolve(replies[type])) }) : resolve(replies[type]))) },
      storage: { local: { get: async () => ({}) } },
    },
  });
  await import(`${new URL("../../../src/content/caret/main.ts", import.meta.url).href}?run_${Math.random()}`);

  const run = (id: string, args: Args = {}) => handlers.get(id)!(args);
  const settle = async () => {
    for (let round = 0; round < 5; round++) await new Promise((resume) => setImmediate(resume));
  };
  return {
    facts,
    asked,
    settle,
    host,
    hold: (type: string) => void held_types.add(type),
    // Lets the held messages of a type go, or only the oldest.
    answer: async (type: string, only_oldest = false) => {
      for (const message of waiting.splice(0)) message.type === type && !(only_oldest && waiting.released) ? (message.release(), (waiting.released = true)) : waiting.push(message);
      waiting.released = false;
      await settle();
    },
    waiting_for: (type: string) => waiting.filter((message) => message.type === type).length,
    enter: (mode: string) => run("caret.mode", { mode }),
    async type_search() {
      void run("find.open", { direction: "forward" });
      void run("find.live", { text: QUERY, report: () => {} });
      await settle();
    },
    // As the line closes: the mode first, then the end of the search. The line gives up the focus later in the same turn.
    press_enter: () => {
      set_mode("normal");
      void run("find.end", { keep: true });
      facts.focused = null;
    },
    press_escape: () => run("find.clear"),
    press_line_escape: () => {
      set_mode("normal");
      void run("find.end", { keep: false });
      facts.focused = null;
    },
    press_n: () => run("find.next"),
    highlighted: () => highlights.has("oasis-find-current"),
    // Where the session shows its caret: the cell in caret mode, the end of the selection in visual mode.
    caret_at: () => (facts.mode === "caret" ? highlights.get("oasis-caret")?.[0]?.startOffset : ranges[0] && ranges[0].endOffset - 1),
  };
}

const button = () => ({ matches: (selector: string) => selector.includes("button"), hasAttribute: () => false, addEventListener: () => {}, blur: () => {} });

for (const mode of ["caret", "visual"]) {
  test(`a search opened from ${mode} mode takes the caret to its match once the scan ends`, async () => {
    const page = await start_bundle();
    page.enter(mode);
    assert.equal(page.caret_at(), 0);
    await page.type_search();
    page.press_enter();
    await page.answer("find_scan");
    assert.deepEqual([page.facts.mode, page.caret_at(), page.highlighted()], [mode, MATCH_AT, true]);
  });

  for (const held of ["find_scan", "register_write"]) test(`Escape before the ${held} answer of a search opened from ${mode} mode leaves the caret and brings the mode back`, async () => {
    const page = await start_bundle();
    page.hold(held);
    page.enter(mode);
    await page.type_search();
    page.press_enter();
    if (held !== "find_scan") await page.answer("find_scan");
    assert.equal(page.facts.mode, "normal", "the search ended before the Escape");
    assert.deepEqual(page.press_escape(), { ok: true, cancelled: true });
    await page.answer(held);
    await page.answer("register_write");
    assert.deepEqual([page.facts.mode, page.caret_at(), page.highlighted()], [mode, 0, false]);
  });

  test(`Escape during the scan brings ${mode} mode back before the scan answers, and the late answer changes nothing`, async () => {
    const page = await start_bundle();
    page.enter(mode);
    await page.type_search();
    page.press_enter();
    await page.settle();
    page.press_escape();
    await page.settle();
    const state = () => [page.facts.mode, page.caret_at(), page.highlighted()];
    assert.deepEqual(state(), [mode, 0, false], "before the answer");
    await page.answer("find_scan");
    assert.deepEqual(state(), [mode, 0, false], "after the answer");
  });

  for (const escape_during of ["scan", "store"]) for (const store_fails of [false, true]) test(`Escape during the ${escape_during} brings ${mode} mode back before the query is stored${store_fails ? ", and a failed store is no unhandled rejection" : ""}`, async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => void unhandled.push(reason);
    process.on("unhandledRejection", note);
    try {
      const page = await start_bundle();
      page.facts.store_fails = store_fails;
      page.hold("register_write");
      page.enter(mode);
      await page.type_search();
      page.press_enter();
      if (escape_during === "store") await page.answer("find_scan");
      page.press_escape();
      await page.settle();
      const state = () => [page.facts.mode, page.caret_at(), page.highlighted()];
      assert.deepEqual(state(), [mode, 0, false], "before the store");
      assert.equal(page.waiting_for("register_write"), 2, "the query was not stored");
      await page.answer("register_write");
      assert.deepEqual(state(), [mode, 0, false], "after the store");
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  test(`the late answer of an escaped search from ${mode} mode leaves a newer search alone`, async () => {
    const page = await start_bundle();
    page.enter(mode);
    await page.type_search();
    page.press_enter();
    page.press_escape();
    await page.settle();
    assert.equal(page.facts.mode, mode);
    await page.type_search();
    await page.answer("find_scan", true);
    assert.deepEqual([page.facts.mode, page.highlighted()], ["cmdline", false]);
    await page.answer("find_scan");
    page.press_enter();
    await page.settle();
    assert.deepEqual([page.facts.mode, page.caret_at(), page.highlighted()], [mode, MATCH_AT, true]);
  });

  test(`a new search from ${mode} mode, opened while the escaped one still scans, lands as usual`, async () => {
    const page = await start_bundle();
    page.enter(mode);
    await page.type_search();
    page.press_enter();
    page.press_escape();
    await page.type_search();
    await page.answer("find_scan");
    assert.equal(page.facts.mode, "cmdline", "the escaped search closed the new line");
    page.press_enter();
    await page.settle();
    assert.deepEqual([page.facts.mode, page.caret_at(), page.highlighted()], [mode, MATCH_AT, true]);
  });
}

test("Escape before the answer drops it, and a search onto a button whose line just closed takes the focus", async () => {
  for (const escaped of [false, true]) {
    const page = await start_bundle();
    await page.type_search();
    await page.answer("find_scan");
    page.facts.focused = { name: "search line", blur: () => {} };
    page.press_enter();
    await page.settle();
    assert.equal(page.asked.length, 1);
    if (escaped) page.press_escape();
    const target = button();
    page.asked[0]!.take(target, () => void (page.facts.focused = target));
    assert.equal(page.facts.focused, escaped ? null : target);
  }
});

test("a focus the user moves while the ended search scans stays, and a later n takes it", async () => {
  const page = await start_bundle();
  await page.type_search();
  page.facts.focused = { name: "search line", blur: () => {} };
  page.press_enter();
  await page.settle();
  const clicked = (page.facts.focused = button());
  await page.answer("find_scan");
  assert.deepEqual([page.asked.length, page.highlighted()], [0, true]);
  assert.equal(page.facts.focused, clicked);
  void page.press_n();
  await page.settle();
  const target = button();
  page.asked[0]!.take(target, () => void (page.facts.focused = target));
  assert.equal(page.facts.focused, target);
});

test("an Enter right after an n waits for its target, also when a moved focus or Escape on the line left the search before it without a landing", async () => {
  for (const before of ["focus moved", "Escape on the line"]) {
    const page = await start_bundle();
    await page.type_search();
    if (before === "focus moved") {
      page.press_enter();
      await page.settle();
      page.facts.focused = button();
    } else page.press_line_escape();
    await page.answer("find_scan");
    void page.press_n();
    await page.settle();
    if (page.asked.length === 0) await page.answer("find_scan");
    assert.equal(page.asked.length, 1, before);
    // The fake counts no key press, as when the Enter came before the n landed.
    assert.doesNotThrow(() => page.host.match_target_!(), before);
  }
});
