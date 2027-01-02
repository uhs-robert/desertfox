import assert from "node:assert/strict";
import { test } from "node:test";
import { create_find } from "../../../src/content/caret/find_session.ts";
import type { FindDeps } from "../../../src/content/caret/find_session.ts";
import { create_page_text } from "../../../src/content/caret/page_text.ts";
import type { ScanRegex } from "../../../src/content/caret/find_match.ts";
import type { Outcome } from "../../../src/shared/index.ts";
import { scan_regex } from "../../../src/background/regex_scan.ts";
import type { TextModel } from "../../../src/content/caret/text_model.ts";

// A MutationObserver whose records wait until the test delivers them, as the browser's wait for a microtask checkpoint.
function fake_observer() {
  const observers: FakeObserver[] = [];
  class FakeObserver {
    targets: unknown[] = [];
    pending: MutationRecord[] = [];
    callback: MutationCallback;
    constructor(callback: MutationCallback) {
      this.callback = callback;
      observers.push(this);
    }
    observe = (target: unknown) => void this.targets.push(target);
    disconnect = () => void ((this.targets = []), (this.pending = []));
    takeRecords = () => this.pending.splice(0);
  }
  const queue = (record: MutationRecord) => observers.forEach((observer) => observer.targets.length > 0 && observer.pending.push(record));
  const deliver = () =>
    observers.forEach((observer) => {
      const records = observer.takeRecords();
      if (records.length > 0) observer.callback(records, observer as unknown as MutationObserver);
    });
  return { observer_class: FakeObserver as unknown as typeof MutationObserver, queue, deliver, watched: () => observers.flatMap((observer) => observer.targets) };
}

const page_record = { type: "characterData", target: {}, addedNodes: [], removedNodes: [] } as unknown as MutationRecord;

// A page of "ab ab ab": matches of "ab" start at 0, 3 and 6.
function fake_page(page_text = "ab ab ab") {
  (globalThis as { document?: unknown }).document = { name: "page" };
  const painted_: { current: number; count: number }[] = [];
  const toasts: string[] = [];
  const registers = new Map<string, string>();
  const facts = { in_panel: false };
  const gates: (() => void)[] = [];
  let clears = 0;
  let selection = ["start"];
  let clock = 0;
  const observer = fake_observer();
  let builds = 0;
  const pending_hosts_: unknown[] = [];
  // Each scroll to a match: its first index and the line it keeps clear of.
  const scrolls: { first: number; line: unknown }[] = [];
  // The background scan, answered in place after one gate, so a newer keystroke can arrive while it runs.
  let background: ScanRegex = async (text, { source, flags }) => ({ ok: true, ...scan_regex({ text, source, flags }) });
  const make_model = (): TextModel =>
    (builds++, { text: page_text, trees: [], empty_trees_: [], pending_hosts_: [...pending_hosts_], frames: [], point_at_: (index: number) => ({ node: { index }, offset: 0 }), index_of_: (node: { index: number }) => node.index }) as unknown as TextModel;
  const shared_text = create_page_text({ build_model_: make_model, observer_class: observer.observer_class });
  // The start of each match the focus followed.
  const focused: (number | undefined)[] = [];
  const deps: FindDeps = {
    page_text: shared_text,
    start_index_: () => 0,
    painter: {
      paint: (_model, matches, current) => (painted_.push({ current, count: matches.from.length }), 0),
      clear: () => void clears++,
    },
    scroll_to_: (_model, first, _last, line) => void scrolls.push({ first, line }),
    read_colors_: async () => ({ all: { dark: ["#1", "#2"], light: ["#1", "#2"] }, current: { dark: ["#1", "#2"], light: ["#1", "#2"] } }),
    get_register_: async (name) => registers.get(name),
    set_register_: async (name, text) => void registers.set(name, text),
    // Each match ends a slice, and the page runs only when the test lets the scan go on.
    slicing: (is_stale_) => ({ is_stale_, now: () => (clock += 10), slice_ms_: 8, yield_to_page_: () => new Promise<void>((resume) => gates.push(resume)) }),
    in_panel: () => facts.in_panel,
    scan_regex: async (text, regex) => {
      await new Promise<void>((resume) => gates.push(resume));
      return background(text, regex);
    },
    // The mark is the selection array itself, and a click replaces it.
    selections: { mark: () => selection as never, moved_since_: (mark) => mark !== (selection as never) },
    focus_target_: (node) => void focused.push((node as { index?: number } | undefined)?.index),
  };
  const settle = async () => {
    for (let round = 0; round < 30; round++) {
      while (gates.length > 0) gates.shift()!();
      await new Promise((resume) => setImmediate(resume));
    }
  };
  const change_page = () => {
    observer.queue(page_record);
    observer.deliver();
  };
  return { focused, scrolls, deps, make_model, pending_hosts_, builds: () => builds, change_page, painted_, toasts, registers, settle, clears: () => clears, set_selection: (next: string[]) => (selection = next), set_background: (next: ScanRegex) => (background = next), facts, host: { show_toast_: (message: string) => void toasts.push(message) } };
}

test("a search begun while Enter waits for the old scan keeps its own state", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  const ending = find.end(true);
  find.begin("forward");
  await page.settle();
  await ending;
  find.update("ab", () => {});
  await page.settle();
  assert.equal(page.painted_.length > 0, true, "the new line found nothing");
  const before = page.clears();
  await find.end(false);
  assert.equal(page.clears(), before + 1, "Escape did not clear the highlights of the new line");
});

test("n right after Enter waits for the search to finish and then steps", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  void find.end(true);
  const stepping = find.step(false);
  await page.settle();
  await stepping;
  assert.deepEqual(page.toasts, ["2 of 3"]);
});

test("Escape clears the highlights, keeps the query and the match, and n goes on from it", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  const before = page.clears();
  await find.end(false);
  assert.equal(page.clears(), before + 1);
  assert.equal(page.registers.get("/"), "ab");
  assert.equal(page.registers.get("/:direction"), "forward");
  await find.step(false);
  assert.deepEqual(page.toasts, ["2 of 3"]);
  await find.step(true);
  assert.deepEqual(page.toasts, ["2 of 3", "1 of 3"]);
});

test("a caret session starts at the match until a later selection takes its place", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(true);
  const model = page.make_model();
  assert.equal(find.position(model), 0);
  page.set_selection(["clicked"]);
  assert.equal(find.position(model), undefined);
});

test("n with no search made answers failed and shows nothing itself", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  assert.deepEqual(await find.step(false), { ok: false, message: "No previous search" });
  assert.deepEqual(page.toasts, []);
});

test("n answers done on a match and failed when the last search has no match any more", async () => {
  const page = fake_page();
  page.registers.set("/", "ab");
  page.registers.set("/:direction", "forward");
  const find = create_find(page.host, page.deps);
  const found = find.step(false);
  await page.settle();
  assert.deepEqual(await found, { ok: true });
  page.registers.set("/", "zz");
  const lost = create_find(page.host, page.deps).step(false);
  await page.settle();
  assert.deepEqual(await lost, { ok: false, message: "Not found: zz" });
  assert.deepEqual(page.toasts, ["1 of 3"]);
});

test("a step that a newer one replaced answers cancelled", async () => {
  const page = fake_page();
  page.registers.set("/", "ab");
  page.registers.set("/:direction", "forward");
  const find = create_find(page.host, page.deps);
  const first = find.step(false);
  find.begin("forward");
  await page.settle();
  assert.deepEqual(await first, { ok: true, cancelled: true });
});

test("two quick n presses move two matches, even when the register still has to be read", async () => {
  const page = fake_page();
  page.registers.set("/", "ab");
  page.registers.set("/:direction", "forward");
  const find = create_find(page.host, page.deps);
  const first = find.step(false);
  const second = find.step(false);
  await page.settle();
  await Promise.all([first, second]);
  assert.deepEqual(page.toasts, ["1 of 3", "2 of 3"]);
});

test("a search that finds nothing, or ends with Escape, does not keep the old match as the position", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(true);
  const model = page.make_model();
  assert.equal(find.position(model), 0);
  find.begin("forward");
  find.update("zz", () => {});
  await page.settle();
  await find.end(false);
  assert.equal(find.position(model), undefined);
});

test("a costly pattern is not searched, says so, and leaves the older results in place", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  const lines: string[] = [];
  find.update("(a+)", (status) => lines.push(status));
  await page.settle();
  const painted = page.painted_.length;
  const clears = page.clears();
  find.update("(a+)+", (status) => lines.push(status));
  await page.settle();
  assert.equal(page.painted_.length, painted);
  assert.equal(page.clears(), clears);
  assert.match(lines.at(-1)!, /too slow/);
});

test("a keystroke after a costly one searches again, and a newer keystroke still drops an older scan", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  const lines: string[] = [];
  find.update("a", (status) => lines.push(`a:${status}`));
  find.update("(a+)+", (status) => lines.push(`costly:${status}`));
  find.update("ab", (status) => lines.push(`ab:${status}`));
  await page.settle();
  assert.deepEqual(lines.filter((line) => line.startsWith("a:")), []);
  assert.deepEqual(lines.at(-1), "ab:1 of 3");
  assert.equal(page.painted_.length, 1);
});

test("n on a costly last search searches its characters as text and does not hang", async () => {
  const page = fake_page();
  page.registers.set("/", "(a+)+$");
  page.registers.set("/:direction", "forward");
  const find = create_find(page.host, page.deps);
  assert.deepEqual(await find.step(false), { ok: false, message: "Not found: (a+)+$" });
});

test("Enter on a costly pattern scans its characters as text instead of leaving no match", async () => {
  const page = fake_page("x (a|b)+ y");
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("(a|b)+", () => {});
  await page.settle();
  assert.equal(page.painted_.length, 0, "the costly pattern was scanned while typing");
  const ending = find.end(true);
  await page.settle();
  await ending;
  assert.equal(page.painted_.length, 1);
  assert.equal(find.position(page.make_model()), 2);
});

test("a change to the page makes the next n read the model again, and no change keeps it", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(true);
  const built = page.builds();
  await find.step(false);
  assert.equal(page.builds(), built, "an unchanged page was read again");
  page.change_page();
  await page.settle();
  const stepping = find.step(false);
  await page.settle();
  await stepping;
  assert.equal(page.builds(), built + 1);
});

test("a change to the page makes the next keystroke read the model again", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  const built = page.builds();
  page.change_page();
  find.update("ab ", () => {});
  await page.settle();
  assert.equal(page.builds(), built + 1);
});

test("a search that begins at a point looks past it going forward", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  const reports: string[] = [];
  find.begin("forward", { node: { index: 3 } as unknown as Node, offset: 0 });
  find.update("ab", (status) => reports.push(status));
  await page.settle();
  assert.equal(reports.at(-1), "3 of 3");
});

test("a jump searches from the word, forward past it and backward before it, and sets the last search", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  const from = { node: { index: 3 } as unknown as Node, offset: 0 };
  const forward = find.jump("ab", "forward", from);
  await page.settle();
  assert.deepEqual(await forward, { ok: true });
  assert.deepEqual(page.toasts, ["3 of 3"]);
  assert.equal(page.registers.get("/"), "ab");
  const backward = find.jump("ab", "backward", from);
  await page.settle();
  await backward;
  assert.equal(page.toasts.at(-1), "1 of 3");
  assert.equal(page.registers.get("/:direction"), "backward");
});

test("a rebuild during typing keeps the origin of a search that began at a point", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  const reports: string[] = [];
  find.begin("forward", { node: { index: 3 } as unknown as Node, offset: 0 });
  find.update("ab", (status) => reports.push(status));
  await page.settle();
  page.change_page();
  find.update("a", (status) => reports.push(status));
  await page.settle();
  assert.equal(reports.at(-1), "3 of 3");
});

test("a step from a caret goes on from the caret and not from the last match", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(true);
  const stepping = find.step(false, { node: { index: 3 } as unknown as Node, offset: 0 });
  await page.settle();
  await stepping;
  assert.deepEqual(page.toasts, ["3 of 3"]);
  const backward = find.step(true, { node: { index: 3 } as unknown as Node, offset: 0 });
  await page.settle();
  await backward;
  assert.equal(page.toasts.at(-1), "1 of 3");
});

// "a.*c" as a regex finds "abc" at 5. Searched as text it finds its own characters at 0.
const TIMES_OUT: ScanRegex = async () => ({ ok: false, reason: "timeout" });

test("a regex past the time limit says so while typing and leaves the older results in place", async () => {
  const page = fake_page("a.*c abc");
  page.set_background(TIMES_OUT);
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  const lines: string[] = [];
  find.update("a", (status) => lines.push(status));
  await page.settle();
  const painted = page.painted_.length;
  const clears = page.clears();
  find.update("a.*c", (status) => lines.push(status));
  await page.settle();
  assert.equal(page.painted_.length, painted);
  assert.equal(page.clears(), clears);
  assert.equal(lines.at(-1), "Pattern too slow, stopped after 0.3 s: a.*c");
});

test("Enter on a regex past the time limit searches it as text, and n then carries the note", async () => {
  const page = fake_page("a.*c abc a.*c");
  page.set_background(TIMES_OUT);
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("a.*c", () => {});
  await page.settle();
  assert.equal(page.painted_.length, 0);
  const ending = find.end(true);
  await page.settle();
  await ending;
  assert.equal(page.painted_.length, 1);
  assert.equal(find.position(page.make_model()), 0);
  const stepping = find.step(false);
  await page.settle();
  await stepping;
  assert.deepEqual(page.toasts, ["2 of 2 (too slow as a regex, searched as text)"]);
});

test("n on a last search that runs past the time limit searches it as text with the note", async () => {
  const page = fake_page("x a.*c abc");
  page.set_background(TIMES_OUT);
  page.registers.set("/", "a.*c");
  page.registers.set("/:direction", "forward");
  const find = create_find(page.host, page.deps);
  const stepping = find.step(false);
  await page.settle();
  assert.deepEqual(await stepping, { ok: true });
  assert.deepEqual(page.toasts, ["1 of 1 (too slow as a regex, searched as text)"]);
});

test("a search after a timeout runs as a regex again", async () => {
  const page = fake_page("a.*c abc");
  page.set_background(TIMES_OUT);
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  const lines: string[] = [];
  find.update("a.*c", (status) => lines.push(status));
  await page.settle();
  page.set_background(async (text, { source, flags }) => ({ ok: true, ...scan_regex({ text, source, flags }) }));
  find.update("a.c", (status) => lines.push(status));
  await page.settle();
  assert.equal(lines.at(-1), "1 of 1");
  await find.end(true);
  assert.equal(find.position(page.make_model()), 5);
});

test("a regex answer that comes back after a newer keystroke is dropped", async () => {
  const page = fake_page("a.*c abc");
  const answers: (() => void)[] = [];
  // The first scan answers only after the second keystroke has been searched.
  page.set_background((text, { source, flags }) => new Promise((resolve) => answers.push(() => resolve({ ok: true, ...scan_regex({ text, source, flags }) }))));
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  const lines: string[] = [];
  find.update("a.c", (status) => lines.push(`old:${status}`));
  await page.settle();
  find.update("abc", (status) => lines.push(`new:${status}`));
  await page.settle();
  answers.shift()!();
  await page.settle();
  assert.deepEqual(lines, ["new:1 of 1"]);
  assert.equal(page.painted_.length, 1);
});

test("a failed background scan shows a toast and the next keystroke searches again", async () => {
  const page = fake_page("a.*c abc");
  page.set_background(async () => ({ ok: false, reason: "failed", message: "worker broke" }));
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("a.c", () => {});
  await page.settle();
  assert.deepEqual(page.toasts, ["Search failed: worker broke"]);
  page.set_background(async (text, { source, flags }) => ({ ok: true, ...scan_regex({ text, source, flags }) }));
  const lines: string[] = [];
  find.update("a.c", (status) => lines.push(status));
  await page.settle();
  assert.deepEqual(lines, ["1 of 1"]);
});

const in_place: ScanRegex = async (text, { source, flags }) => ({ ok: true, ...scan_regex({ text, source, flags }) });

test("Enter after a timeout searches as text even when older results of the same query stay on the page", async () => {
  // As a regex "a.c" finds "abc" at 5. As text it finds nothing.
  const page = fake_page("a.*c abc");
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("a.c", () => {});
  await page.settle();
  page.set_background(TIMES_OUT);
  find.update("a.cd", () => {});
  await page.settle();
  find.update("a.c", () => {});
  await page.settle();
  const ending = find.end(true);
  await page.settle();
  await ending;
  assert.equal(find.position(page.make_model()), undefined, "Enter kept the matches of the older regex run");
});

test("a timeout stops counting_ once a later regex run of the same text answers", async () => {
  // As a regex the pattern finds nothing: the "c" is followed by "(", not "q". As text it finds itself at 0.
  const page = fake_page("a.*c(?=q) z");
  page.set_background(TIMES_OUT);
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("a.*c(?=q)", () => {});
  await page.settle();
  page.set_background(in_place);
  find.update("a.*c(?=", () => {});
  await page.settle();
  const lines: string[] = [];
  find.update("a.*c(?=q)", (status) => lines.push(status));
  await page.settle();
  assert.deepEqual(lines, ["Not found: a.*c(?=q)"]);
  const ending = find.end(true);
  await page.settle();
  await ending;
  assert.equal(find.position(page.make_model()), undefined, "Enter searched the pattern as text after the regex answered");
});

test("n on a pattern that timed out searches as text at once on each later press, even after the page changed", async () => {
  const page = fake_page("x a.*c abc");
  let scans = 0;
  page.set_background(async () => (scans++, { ok: false, reason: "timeout" }));
  page.registers.set("/", "a.*c");
  page.registers.set("/:direction", "forward");
  const find = create_find(page.host, page.deps);
  const first = find.step(false);
  await page.settle();
  await first;
  page.change_page();
  const second = find.step(false);
  await page.settle();
  await second;
  assert.equal(scans, 1, "the second n waited for the regex again");
  assert.deepEqual(page.toasts, ["1 of 1 (too slow as a regex, searched as text)", "1 of 1, wrapped (too slow as a regex, searched as text)"]);
});

test("n after Enter on a pattern that timed out does not run the regex again", async () => {
  const page = fake_page("a.*c abc a.*c");
  let scans = 0;
  page.set_background(async () => (scans++, { ok: false, reason: "timeout" }));
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("a.*c", () => {});
  await page.settle();
  const ending = find.end(true);
  await page.settle();
  await ending;
  page.change_page();
  const stepping = find.step(false);
  await page.settle();
  await stepping;
  assert.equal(scans, 1);
  assert.deepEqual(page.toasts, ["2 of 2 (too slow as a regex, searched as text)"]);
});

// A custom element that gains a shadow root fires no mutation, so the model lists it and `n` checks the list.
async function step_after_host_change(host: Record<string, unknown>, change: () => void) {
  const page = fake_page();
  page.pending_hosts_.push(host);
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(true);
  const step = async () => {
    const stepping = find.step(false);
    await page.settle();
    await stepping;
  };
  await step();
  const before = page.builds();
  await step();
  assert.equal(page.builds(), before, "n read the page again with nothing changed");
  change();
  page.pending_hosts_.length = 0;
  await step();
  const after_change = page.builds();
  await step();
  assert.equal(page.builds(), after_change, "n read the page again after the model took the new root");
  return { before, after_change };
}

test("n reads the page once after a custom element gains a shadow root", async () => {
  const host: Record<string, unknown> = { shadowRoot: null };
  const { before, after_change } = await step_after_host_change(host, () => (host.shadowRoot = {}));
  assert.equal(after_change, before + 1);
});

test("n reads the page once after a custom element gains a closed shadow root", async () => {
  const host: Record<string, unknown> = { shadowRoot: null, openOrClosedShadowRoot: null };
  const { before, after_change } = await step_after_host_change(host, () => (host.openOrClosedShadowRoot = {}));
  assert.equal(after_change, before + 1);
});

// R6: a caret key reads the page again while `n` scans the model it read before. The search keeps its own model, and the session carries the match over by DOM point.
test("n that scans while the session reads the page again lands on its match in the newer model", async () => {
  const page = fake_page();
  const observer = fake_observer();
  const nodes = Array.from({ length: 8 }, (_, index) => ({ index }));
  let prefix = "";
  const texts: string[] = [];
  const build_model_ = (): TextModel => {
    const shift = prefix.length;
    texts.push(prefix + "ab ab ab");
    return {
      text: prefix + "ab ab ab",
      trees: [],
      empty_trees_: [],
      pending_hosts_: [],
      frames: [],
      point_at_: (index: number) => ({ node: nodes[index - shift], offset: 0 }),
      index_of_: (node: unknown) => {
        const at = nodes.indexOf(node as { index: number });
        return at < 0 ? undefined : at + shift;
      },
    } as unknown as TextModel;
  };
  const page_text = create_page_text({ build_model_, observer_class: observer.observer_class });
  const find = create_find(page.host, { ...page.deps, page_text });
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(true);
  prefix = "zz ";
  observer.queue(page_record);
  const stepping = find.step(false);
  await new Promise((resume) => setImmediate(resume));
  assert.deepEqual(texts, ["ab ab ab", "zz ab ab ab"], "n has not read the page before the session did");
  prefix = "yyyy ";
  observer.queue(page_record);
  const session_model = page_text.current();
  assert.equal(session_model.text, "yyyy ab ab ab");
  await page.settle();
  assert.deepEqual(await stepping, { ok: true });
  assert.deepEqual(page.toasts, ["2 of 3"]);
  assert.equal(find.position(session_model), 8, "the match did not carry into the model the session read");
});

// The caret bundle stops watching the page once no session is open and the search no longer uses its text.
test("the search uses the page text while its line is open and after it found one, and not after a line that found nothing", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  assert.equal(find.uses_page_text_(), false);
  find.begin("forward");
  assert.equal(find.uses_page_text_(), true);
  find.update("zz", () => {});
  await page.settle();
  await find.end(true);
  assert.equal(find.uses_page_text_(), false);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(false);
  assert.equal(find.uses_page_text_(), true);
});

test("a panel of another add-on keeps its own last search: none of the register's reaches it, and its own reaches no register", async () => {
  const page = fake_page();
  page.facts.in_panel = true;
  page.registers.set("/", "ab").set("/:direction", "forward");
  const find = create_find(page.host, { ...page.deps, get_register_: async () => assert.fail("a panel read a register") });
  assert.deepEqual(await find.step(false), { ok: false, message: "No previous search" });
  assert.deepEqual([page.painted_, page.toasts], [[], []], "nothing is marked where the add-on can read it");
  const jumped = find.jump("b", "forward", "start" as never);
  await page.settle();
  await jumped;
  assert.equal(page.registers.get("/"), "ab");
  const stepped = find.step(false);
  await page.settle();
  assert.deepEqual(await stepped, { ok: true });
  assert.equal(page.toasts.at(-1), "2 of 3");
});

test("a search in a panel that finds nothing does not name its text", async () => {
  const page = fake_page();
  page.facts.in_panel = true;
  const find = create_find(page.host, page.deps);
  const jumped = find.jump("zz", "forward", "start" as never);
  await page.settle();
  assert.deepEqual(await jumped, { ok: false, message: "Not found" });
});

test("clearing the highlights says whether there were any", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  assert.equal(find.clear(), undefined);
  const jumped = find.jump("ab", "forward", "start" as never);
  await page.settle();
  await jumped;
  assert.deepEqual(find.clear(), { ok: true, cancelled: true });
  assert.equal(find.clear(), undefined);
});

test("the live search keeps its match clear of the line the host measured, again after each resize, and n and N know no line", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  // Before the host has measured the line, and for good in a subframe whose line the top frame draws, the match keeps clear of the bottom edge.
  find.update("ab", () => {});
  await page.settle();
  assert.deepEqual(page.scrolls, [{ first: 0, line: "unmeasured" }]);
  // The line grew, as the note opens: the match moves clear of the new box at once.
  const tall = { top: 400, bottom: 700 };
  find.place_line(tall);
  assert.deepEqual(page.scrolls.at(-1), { first: 0, line: tall });
  find.update("b", () => {});
  await page.settle();
  assert.deepEqual(page.scrolls.at(-1), { first: 1, line: tall });
  await find.end(true);
  const scrolled = page.scrolls.length;
  // A line box after the end belongs to no search.
  find.place_line({ top: 0, bottom: 50 });
  assert.equal(page.scrolls.length, scrolled);
  await find.step(false);
  assert.deepEqual(page.scrolls.at(-1), { first: 4, line: undefined });
});

test("a line box before the first match only waits for it", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  const top_line = { top: 0, bottom: 60 };
  find.place_line(top_line);
  assert.deepEqual(page.scrolls, []);
  find.update("ab", () => {});
  await page.settle();
  assert.deepEqual(page.scrolls, [{ first: 0, line: top_line }]);
});

// A count of n steps lands where n single steps land, with one paint, one scroll and one toast. A visual session moves its caret to each match, so a step starts from the last match.
const position_in = (toast: string, match_width = 3): number => (Number(/^(\d+) of/.exec(toast)![1]) - 1) * match_width;
const at_index = (index: number) => ({ node: { index } as unknown as Node, offset: 0 });

async function settled_step(page: ReturnType<typeof fake_page>, find: ReturnType<typeof create_find>, reverse: boolean, from?: ReturnType<typeof at_index>, count?: number): Promise<Outcome> {
  const stepping = find.step(reverse, from, count);
  await page.settle();
  return stepping;
}

type Start = "kept match" | "register only" | "caret";
async function make_start(text: string, start: Start) {
  const page = fake_page(text);
  const find = create_find(page.host, page.deps);
  if (start === "kept match") {
    find.begin("forward");
    find.update("ab", () => {});
    await page.settle();
    await find.end(true);
  } else {
    page.registers.set("/", "ab");
    page.registers.set("/:direction", "forward");
  }
  return { page, find };
}

test("a counted step lands on the match that many single steps reach, wrap included, from every start", async () => {
  for (const text of ["ab ab ab", "ab", "ab ab ab ab ab"]) {
    const total = (text.length + 1) / 3;
    for (const start of ["kept match", "register only", "caret"] as const) {
      for (const reverse of [false, true]) {
        for (const count of [1, 2, 3, 4, 7, 100, 1_000_000_007, Number.MAX_SAFE_INTEGER]) {
          const origin = start === "caret" ? at_index(3 * (total - 1)) : undefined;
          const single = await make_start(text, start);
          const small = Math.min(count, 4 * total + 2);
          // Reference: walk the single steps, but only as many as the count needs modulo a lap, plus a lap to see the wrap.
          let from = origin;
          let wrapped = false;
          for (let step = 0; step < small; step++) {
            await settled_step(single.page, single.find, reverse, from);
            wrapped ||= single.page.toasts.at(-1)!.includes("wrapped");
            if (start === "caret") from = at_index(position_in(single.page.toasts.at(-1)!));
          }
          const reference_index = Number(/^(\d+) of/.exec(single.page.toasts.at(-1)!)![1]);
          const counted = await make_start(text, start);
          const before = { paints: counted.page.painted_.length, scrolls: counted.page.scrolls.length };
          assert.deepEqual(await settled_step(counted.page, counted.find, reverse, origin, count), { ok: true });
          assert.equal(counted.page.toasts.length, 1, "one toast");
          assert.equal(counted.page.painted_.length - before.paints, 1, "one paint");
          assert.equal(counted.page.scrolls.length - before.scrolls, 1, "one scroll");
          const label = `${total} matches, ${start}, ${reverse ? "N" : "n"}, count ${count}`;
          if (count === small) {
            const last = single.page.toasts.at(-1)!;
            assert.equal(counted.page.toasts[0], wrapped && !last.includes("wrapped") ? `${last}, wrapped` : last, label);
          } else {
            // Beyond the reference walk: the same place as `count` reduced to the walk's lap, and a wrap, since a lap was passed.
            const lap = (count - small) % total;
            const place = reverse ? (((reference_index - 1 - lap) % total) + total) % total : (reference_index - 1 + lap) % total;
            assert.match(counted.page.toasts[0]!, new RegExp(`^${place + 1} of ${total}, wrapped$`), label);
          }
        }
      }
    }
  }
});

test("a counted step with no match or no search fails once and shows nothing", async () => {
  const none = fake_page();
  none.registers.set("/", "zz");
  none.registers.set("/:direction", "forward");
  assert.deepEqual(await settled_step(none, create_find(none.host, none.deps), false, undefined, 5), { ok: false, message: "Not found: zz" });
  assert.deepEqual(none.toasts, []);
  const unsearched = fake_page();
  assert.deepEqual(await settled_step(unsearched, create_find(unsearched.host, unsearched.deps), false, undefined, 5), { ok: false, message: "No previous search" });
});

test("a counted step wraps once in the toast however many laps it makes, and says nothing of wrapping when it stays inside the list", async () => {
  const { page, find } = await make_start("ab ab ab", "kept match");
  await settled_step(page, find, false, undefined, 5);
  assert.deepEqual(page.toasts, ["3 of 3, wrapped"]);
  const inside = await make_start("ab ab ab ab ab", "register only");
  await settled_step(inside.page, inside.find, false, undefined, 3);
  assert.deepEqual(inside.page.toasts, ["3 of 5"]);
});

test("a counted jump (3*) lands on the third match from the word, forward and backward", async () => {
  const page = fake_page("ab ab ab ab ab");
  const find = create_find(page.host, page.deps);
  const forward = find.jump("ab", "forward", at_index(3), 3);
  await page.settle();
  assert.deepEqual(await forward, { ok: true });
  assert.deepEqual(page.toasts, ["5 of 5"]);
  const backward = find.jump("ab", "backward", at_index(9), 4);
  await page.settle();
  await backward;
  assert.equal(page.toasts.at(-1), "5 of 5, wrapped");
  assert.equal(page.toasts.length, 2);
});

test("Enter follows the match to its link before the query is stored, and Escape or no match leaves no link", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  let focused_when_stored: number | undefined;
  page.deps.set_register_ = async () => void (focused_when_stored ??= page.focused.length);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  // Each new search starts by dropping the link of the old match.
  assert.deepEqual(page.focused, [undefined], "typing moved the focus");
  await find.end(true);
  assert.deepEqual(page.focused, [undefined, 0]);
  assert.equal(focused_when_stored, 2);
  for (const [text, keep] of [["ab", false], ["zz", true]] as const) {
    find.begin("forward");
    find.update(text, () => {});
    await page.settle();
    await find.end(keep);
  }
  assert.deepEqual(page.focused, [undefined, 0, undefined, undefined]);
});

test("n drops the link of a match whose text left the page", async () => {
  const page = fake_page();
  page.registers.set("/", "zz");
  page.registers.set("/:direction", "forward");
  const stepping = create_find(page.host, page.deps).step(false);
  await page.settle();
  assert.equal((await stepping).ok, false);
  assert.deepEqual(page.focused, [undefined]);
});

test("n, N, a count and a jump follow each match they land on, once", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await find.end(true);
  await find.step(false);
  await find.step(true);
  await find.step(false, undefined, 2);
  const jumped = find.jump("ab", "forward", { node: { index: 0 } as unknown as Node, offset: 0 });
  await page.settle();
  await jumped;
  assert.deepEqual(page.focused, [undefined, 0, 3, 0, 6, 3]);
});

test("Escape while the ended search still scans lands nothing, and keeps the query for n", async () => {
  // As a regex the scan is the background's, and a costly one starts a second scan, as text, only after Enter.
  for (const [query, page_text] of [["ab", "ab ab"], ["a.", "ab ab"], ["(a+)+", "(a+)+ (a+)+"]] as const) {
    const page = fake_page(page_text);
    const find = create_find(page.host, page.deps);
    find.begin("forward");
    find.update(query, () => {});
    const ending = find.end(true);
    await new Promise((resume) => setImmediate(resume));
    const before = page.focused.length;
    assert.deepEqual(find.clear(), { ok: true, cancelled: true }, query);
    // The scan is held until `settle`.
    assert.equal(await Promise.race([ending.then(() => "ended"), new Promise((resume) => setTimeout(resume, 50, "waits"))]), "ended", query);
    await page.settle();
    assert.deepEqual([page.focused.slice(before), page.painted_, find.keeps_match_()], [[], [], false], query);
    assert.equal(page.registers.get("/"), query);
  }
});

test("a new search opened after the Escape is not touched by the end of the old scan", async () => {
  const page = fake_page();
  const find = create_find(page.host, page.deps);
  find.begin("forward");
  find.update("ab", () => {});
  const ending = find.end(true);
  find.clear();
  find.begin("forward");
  find.update("ab", () => {});
  await page.settle();
  await ending;
  assert.equal(find.clear(), undefined, "the open line counts as closed");
  await find.end(true);
  assert.equal(page.focused.at(-1), 0);
  assert.equal(find.keeps_match_(), true);
});
