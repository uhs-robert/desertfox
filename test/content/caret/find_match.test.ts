import assert from "node:assert/strict";
import { test } from "node:test";
import { collect_matches, compile_query, describe_match, describe_timeout, nearest_match, opposite, step_match } from "../../../src/content/caret/find_match.ts";
import type { Matches, ScanRegex, Slicing } from "../../../src/content/caret/find_match.ts";
import { scan_regex } from "../../../src/background/regex_scan.ts";

const never_stale: Slicing = { is_stale_: () => false, yield_to_page_: async () => {}, now: () => 0, slice_ms_: 8 };
// The background's scan, run in place of the Worker.
const in_place: ScanRegex = async (text, { source, flags }) => ({ ok: true, ...scan_regex({ text, source, flags }) });
const scan = async (text: string, query: string) => {
  const compiled = compile_query(query)!;
  return (await collect_matches(text, compiled.search, never_stale, in_place)) as Matches | undefined;
};

test("an empty query compiles to nothing", () => {
  assert.equal(compile_query(""), undefined);
});

test("smartcase: lower case matches both, a capital makes it exact, an escape like \\S does not count", async () => {
  assert.deepEqual((await scan("Foo foo FOO", "foo"))!.from, [0, 4, 8]);
  assert.deepEqual((await scan("Foo foo FOO", "Foo"))!.from, [0]);
  assert.deepEqual((await scan("a1 b2 A3", "\\S\\d"))!.from, [0, 3, 6]);
});

test("an invalid pattern is searched as text and flagged", async () => {
  const query = compile_query("f(o")!;
  assert.equal(query.fallback, "invalid");
  assert.deepEqual((await scan("xf(oy", "f(o"))!.from, [1]);
});

test("a typed space matches a space or a line break, but not inside a character class", async () => {
  assert.deepEqual((await scan("foo bar\nfoo\nbar", "foo bar"))!.from, [0, 8]);
  assert.deepEqual((await scan("a b", "[ ]b"))!.from, [1]);
});

test("empty matches are skipped and the scan still ends", async () => {
  assert.deepEqual(await scan("aab", "x*"), { from: [], to: [] });
  assert.deepEqual(await scan("aab", "a*"), { from: [0], to: [2] });
});

test("nearest_match looks forward from the start or backward before it, and wraps", () => {
  const from = [5, 10, 20];
  assert.deepEqual(nearest_match(from, 10, "forward"), { index: 1, wrapped: false });
  assert.deepEqual(nearest_match(from, 21, "forward"), { index: 0, wrapped: true });
  assert.deepEqual(nearest_match(from, 10, "backward"), { index: 0, wrapped: false });
  assert.deepEqual(nearest_match(from, 5, "backward"), { index: 2, wrapped: true });
  assert.equal(nearest_match([], 0, "forward"), undefined);
});

test("step_match wraps at both ends and N is the opposite direction", () => {
  assert.deepEqual(step_match(2, 3, "forward"), { index: 0, wrapped: true });
  assert.deepEqual(step_match(0, 3, "backward"), { index: 2, wrapped: true });
  assert.deepEqual(step_match(1, 3, "forward"), { index: 2, wrapped: false });
  assert.equal(opposite("forward"), "backward");
  assert.equal(opposite("backward"), "forward");
});

test("step_match with steps lands where that many single steps do, and says when any of them wrapped", () => {
  for (const total of [1, 2, 3, 5]) {
    for (const direction of ["forward", "backward"] as const) {
      for (let index = 0; index < total; index++) {
        let walked = { index, wrapped: false };
        for (let steps = 1; steps <= 12; steps++) {
          const one = step_match(walked.index, total, direction);
          walked = { index: one.index, wrapped: walked.wrapped || one.wrapped };
          assert.deepEqual(step_match(index, total, direction, steps), walked, `${total} matches, ${direction} from ${index}, ${steps} steps`);
        }
      }
    }
  }
  assert.deepEqual(step_match(1, 3, "forward", 1_000_000_007), { index: (1 + 1_000_000_007) % 3, wrapped: true });
  assert.deepEqual(step_match(1, 3, "backward", Number.MAX_SAFE_INTEGER - 5), { index: (((1 - (Number.MAX_SAFE_INTEGER - 5)) % 3) + 3) % 3, wrapped: true });
  assert.deepEqual(step_match(0, 5, "forward", 4), { index: 4, wrapped: false });
  assert.deepEqual(step_match(0, 1, "forward", 7), { index: 0, wrapped: true });
});

test("describe_match counts from one and says when it wrapped or fell back to text", () => {
  assert.equal(describe_match("a", 17, 2, undefined), "3 of 17");
  assert.equal(describe_match("a", 17, 0, undefined, true), "1 of 17, wrapped");
  assert.equal(describe_match("a(", 2, 0, "invalid"), "1 of 2 (not a regex, searched as text)");
  assert.equal(describe_match("zz", 0, 0, undefined), "Not found: zz");
});

test("a scan that a newer keystroke made stale stops and returns nothing", async () => {
  // Each match takes 5 ms on a fake clock, so a slice ends every two matches.
  let clock = 0;
  let newest = 1;
  let yields = 0;
  const slicing: Slicing = {
    is_stale_: () => newest !== 1,
    yield_to_page_: async () => {
      yields++;
      // The next keystroke arrives while the first scan is paused.
      if (yields === 2) newest = 2;
    },
    now: () => (clock += 5),
    slice_ms_: 8,
  };
  const result = await collect_matches("a ".repeat(100), { kind: "folded", regex: /a/gu }, slicing, in_place);
  assert.equal(result, undefined);
  assert.equal(yields, 2);
});

test("a scan that stays current returns every match", async () => {
  let clock = 0;
  const slicing: Slicing = { ...never_stale, now: () => (clock += 5) };
  const result = await collect_matches("a ".repeat(50), { kind: "folded", regex: /a/gu }, slicing, in_place);
  assert.equal((result as Matches).from.length, 50);
});

test("an empty match on text with emoji moves on by a whole code point, so the scan ends", async () => {
  let reads = 0;
  const slicing: Slicing = {
    ...never_stale,
    now: () => {
      if (++reads > 1000) throw new Error("the scan looped");
      return 0;
    },
  };
  const result = await collect_matches("a😀b😀", compile_query("x*")!.search, slicing, async (text, { source, flags }) => {
    // The scan runs in the background, so the guard is on its loop count.
    let steps = 0;
    const exec = RegExp.prototype.exec;
    RegExp.prototype.exec = function (this: RegExp, ...args: [string]) {
      if (++steps > 1000) throw new Error("the scan looped");
      return exec.apply(this, args);
    };
    try {
      return { ok: true, ...scan_regex({ text, source, flags }) };
    } finally {
      RegExp.prototype.exec = exec;
    }
  });
  assert.deepEqual(result, { from: [], to: [] });
});

test("an exact-case plain query is a literal search with no regex, a lower-case one is an escaped regex in the page, and a pattern goes to the background", () => {
  for (const plain of ["Foo", "Foo bar", "A-b", "X/y"]) assert.equal(compile_query(plain)!.search.kind, "literal", plain);
  for (const plain of ["foo", "foo bar", "a-b", "100%"]) {
    const { search } = compile_query(plain)!;
    assert.equal(search.kind, "folded", plain);
    assert.equal(search.kind === "folded" && /[.*+?^${}()|[\]\\]/.test(search.regex.source.replace(/\[ \\n\]/g, "").replace(/\\./g, "")), false, `${plain} keeps no regex syntax`);
  }
  for (const pattern of ["fo.", "a*", "(a)", "a|b", "[ab]", "a+", "a?", "^a", "a$", "\\d", "a{2}"]) assert.equal(compile_query(pattern)!.search.kind, "regex", pattern);
});

test("lower-case plain text folds case like the regex flags: s finds the long s and sigma finds the final sigma", async () => {
  assert.deepEqual((await scan("ſ s S", "s"))!.from, [0, 2, 4]);
  assert.deepEqual((await scan("σ ς Σ", "σ"))!.from, [0, 2, 4]);
});

test("the literal path follows the same space rule as the regex path, and a capital makes it exact", async () => {
  const text = "Foo foo FOO\nfoo bar\nFoo";
  for (const query of ["foo", "Foo", "FOO", "foo bar", "o b"]) {
    const compiled = await scan(text, query);
    const regex = await collect_matches(text, { kind: "regex", regex: new RegExp(query.replace(/ /g, "[ \\n]"), /\p{Lu}/u.test(query) ? "gu" : "giu") }, never_stale, in_place);
    assert.deepEqual(compiled, regex, query);
  }
  assert.deepEqual((await scan("a\nb", "a b"))!.from, [0]);
  assert.deepEqual((await scan("Xa\nb", "Xa b"))!.from, [0]);
});

const COSTLY = ["(a|a){1,40}$", "([)a]+)+$", "(\\)a+)+$", "(a+)+$", "(a|a)*b", "(.*)*x", "((a+))+", "(a*)*", "(x+x+)+y", "(a|b){2,}", "a*a*b", "a*a*a*a*a*a*a*b", "\\w*\\w*\\w*x", ".*.*.*=.*", "a+a+", "\\x61*\\x61*b", "\\u0061+\\u0061+", "\\p{L}*\\p{L}*x", "[ab]*[ab]{2,}c", "(a*a*)b"];
const ORDINARY = ["foo.*bar", "\\d+", "colou?r", "(foo)bar", "(ab)?c", "(ab){2}", "a+b+", "(\\d+)-(\\d+)", "\\(a+\\)", "([)]a)+", "(\\)|b)", "foo", "a.*b", "foo bar", "foo.*bar.*baz", "\\d+\\w+", "a*b*a*c", "\\*a+\\*a+", "\\x61*1*", "\\p{L}*L*", "[a*a*]", "[x+x+]", "\\d*d*"];

test("costly shapes are flagged and ordinary patterns are not", () => {
  for (const pattern of COSTLY) assert.equal(compile_query(pattern)!.fallback, "costly", pattern);
  for (const pattern of ORDINARY) assert.equal(compile_query(pattern)!.fallback, undefined, pattern);
});

test("a costly pattern is searched as its own characters", async () => {
  assert.deepEqual((await scan("x (a+)+$ y", "(a+)+$"))!.from, [2]);
  assert.deepEqual((await scan("x (A+)+$ y", "(A+)+$"))!.from, [2]);
});

test("a costly pattern never reaches exec as a pattern, only as escaped text, and returns within the budget", async () => {
  const searches = COSTLY.map((pattern) => [pattern, compile_query(pattern)!.search] as const);
  const original = RegExp.prototype.exec;
  const sources: string[] = [];
  RegExp.prototype.exec = function (this: RegExp, ...args: [string]) {
    sources.push(this.source);
    return original.apply(this, args);
  };
  let clock = 0;
  try {
    const fake_clock: Slicing = { is_stale_: () => false, yield_to_page_: async () => {}, now: () => clock++, slice_ms_: 8 };
    const text = "a".repeat(40) + "!";
    for (const [pattern, search] of searches) {
      const before = sources.length;
      assert.deepEqual(await collect_matches(text, search, fake_clock, async () => assert.fail(`${pattern} went to the background as a regex`)), { from: [], to: [] }, pattern);
      for (const source of sources.slice(before)) assert.notEqual(source, pattern, `${pattern} ran as a regex`);
    }
  } finally {
    RegExp.prototype.exec = original;
  }
  assert.ok(clock < 200);
});

test("a pattern typed one key at a time is flagged only at the costly steps", () => {
  const steps = ["(", "(a", "(a+", "(a+)", "(a+)+", "(a+)+$"].map((typed) => compile_query(typed)!.fallback);
  assert.deepEqual(steps, ["invalid", "invalid", "invalid", undefined, "costly", "costly"]);
});

test("a (?-i:...) group stays exact under a lowercase query", () => {
  const search = compile_query("(?-i:foo)")!.search;
  assert.equal(search.kind === "regex" && search.regex.test("FOO"), false);
  assert.equal(search.kind === "regex" && (search.regex.lastIndex = 0, search.regex.test("foo")), true);
});

test("a regex goes to the background scan, and its answer becomes the match list, a timeout, nothing or an error", async () => {
  const regex = compile_query("a.*b")!.search;
  assert.equal(regex.kind, "regex");
  const answer = (value: Awaited<ReturnType<ScanRegex>>): ScanRegex => async () => value;
  assert.deepEqual(await collect_matches("ab", regex, never_stale, answer({ ok: true, from: Int32Array.of(0), to: Int32Array.of(2) })), { from: [0], to: [2] });
  assert.equal(await collect_matches("ab", regex, never_stale, answer({ ok: false, reason: "timeout" })), "timeout");
  assert.equal(await collect_matches("ab", regex, never_stale, answer({ ok: false, reason: "superseded" })), undefined);
  await assert.rejects(collect_matches("ab", regex, never_stale, answer({ ok: false, reason: "failed", message: "out of memory" })), /out of memory/);
  // A newer keystroke while the scan ran drops even a good answer.
  assert.equal(await collect_matches("ab", regex, { ...never_stale, is_stale_: () => true }, answer({ ok: true, from: Int32Array.of(0), to: Int32Array.of(2) })), undefined);
});

test("the timeout line names the background's limit", async () => {
  const { FIND_SCAN_LIMIT_MS } = await import("../../../src/background/find_scan.ts");
  assert.equal(describe_timeout("a.*b"), `Pattern too slow, stopped after ${FIND_SCAN_LIMIT_MS / 1000} s: a.*b`);
});

test("a background scan that fails to send is dropped when stale and thrown when current", async () => {
  const regex = compile_query("a.*b")!.search;
  const rejected: ScanRegex = async () => {
    throw new Error("Could not establish connection");
  };
  assert.equal(await collect_matches("ab", regex, { ...never_stale, is_stale_: () => true }, rejected), undefined);
  await assert.rejects(collect_matches("ab", regex, never_stale, rejected), /Could not establish connection/);
});
