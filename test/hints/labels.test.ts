import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_HINT_LETTERS, clean_letters, item_first, keep_labels, make_labels, narrow, overlap_groups, rotate, rotate_back } from "../../src/shared/hints/labels.ts";

const HOME_ROW = [...DEFAULT_HINT_LETTERS];

const prefix_pairs = (labels: string[]) => labels.flatMap((first, i) => labels.filter((second, j) => i !== j && second.startsWith(first)).map((second) => [first, second]));

test("labels are prefix-free, unique and home-row for every count up to 2000", () => {
  for (const count of [0, 1, 2, 8, 9, 10, 17, 81, 82, 200, 729, 730, 2000]) {
    const labels = make_labels(count, HOME_ROW);
    assert.equal(labels.length, count);
    assert.equal(new Set(labels).size, count);
    assert.deepEqual(prefix_pairs(labels), [], `count ${count}`);
    for (const label of labels) assert.match(label, /^[asdfghjkl]+$/);
  }
});

test("few targets get one letter each, in alphabet order", () => {
  assert.deepEqual(make_labels(3, HOME_ROW), ["a", "s", "d"]);
  assert.deepEqual(make_labels(9, HOME_ROW), HOME_ROW);
});

test("more targets than letters split the shortest labels first, so labels stay short", () => {
  const labels = make_labels(12, HOME_ROW);
  assert.equal(Math.max(...labels.map((label) => label.length)), 2);
  assert.equal(labels.filter((label) => label.length === 1).length, 8);
});

test("a custom alphabet is honored and two letters still work", () => {
  const labels = make_labels(5, ["x", "y"]);
  assert.deepEqual(prefix_pairs(labels), []);
  for (const label of labels) assert.match(label, /^[xy]+$/);
});

test("the letters setting is cleaned, and an unusable one falls back to the home row", () => {
  assert.deepEqual(clean_letters("ASDa d"), ["a", "s", "d"]);
  assert.deepEqual(clean_letters("a/b"), ["a", "b"]);
  assert.deepEqual(clean_letters("a/"), HOME_ROW);
  assert.deepEqual(clean_letters("a"), HOME_ROW);
  assert.deepEqual(clean_letters(""), HOME_ROW);
  assert.deepEqual(clean_letters(undefined), HOME_ROW);
});

test("narrow lists labels that still fit and reports a complete one", () => {
  const labels = ["a", "sa", "ss", "sd"];
  assert.deepEqual(narrow(labels, ""), { still_possible_: [0, 1, 2, 3], complete: undefined });
  assert.deepEqual(narrow(labels, "s"), { still_possible_: [1, 2, 3], complete: undefined });
  assert.deepEqual(narrow(labels, "sd"), { still_possible_: [3], complete: 3 });
  assert.deepEqual(narrow(labels, "x"), { still_possible_: [], complete: undefined });
});

const box = (left: number, top: number, size = 10) => ({ left, top, right: left + size, bottom: top + size });

test("overlap_groups joins boxes that cover each other, also through a chain, and ignores touching and lone boxes", () => {
  const boxes = [box(0, 0), box(5, 5), box(10, 10), box(100, 100), box(110, 0)];
  assert.deepEqual(overlap_groups(boxes), [[0, 1, 2]]);
  assert.deepEqual(overlap_groups([box(0, 0), box(10, 0)]), []);
  assert.deepEqual(overlap_groups([]), []);
});

test("overlap_groups lists each group in the order given", () => {
  assert.deepEqual(overlap_groups([box(0, 0), box(50, 50), box(2, 2), box(52, 52)]), [[0, 2], [1, 3]]);
});

test("rotate sends the top to the bottom, and leaves short stacks alone", () => {
  assert.deepEqual(rotate(["a", "b", "c"]), ["c", "a", "b"]);
  assert.deepEqual(rotate(["a", "b"]), ["b", "a"]);
  assert.deepEqual(rotate(["a"]), ["a"]);
  assert.deepEqual(rotate([]), []);
});

test("item_first puts the item's targets first, also those in a shadow root, and keeps every other order", () => {
  const [a, c, d] = [0, 1, 2].map(() => ({ getRootNode: () => ({}) }) as unknown as Element) as [Element, Element, Element];
  const inner_host = {};
  const in_shadow = { getRootNode: () => ({ host: inner_host }) } as unknown as Element;
  const item = { contains: (other: unknown) => other === a || other === inner_host } as unknown as Element;
  const found = [c, a, d, in_shadow].map((element) => ({ element }));
  assert.deepEqual(item_first(found, item).map((target) => target.element), [a, in_shadow, c, d]);
  assert.equal(item_first(found, undefined), found);
});

test("rotate_back sends the bottom to the top, undoes rotate, and leaves short stacks alone", () => {
  assert.deepEqual(rotate_back(["a", "b", "c"]), ["b", "c", "a"]);
  assert.deepEqual(rotate_back(rotate(["a", "b", "c"])), ["a", "b", "c"]);
  assert.deepEqual(rotate_back(["a"]), ["a"]);
  assert.deepEqual(rotate_back([]), []);
});

test("keep_labels: a key that stays keeps its label, a new key takes none that showed, and the set stays free of prefixes", () => {
  const letters = ["a", "s", "d"];
  const check = (before: number[], after: number[]) => {
    const old = new Map(make_labels(before.length, letters).map((label, index) => [before[index]!, label]));
    const labels = keep_labels(old, after, letters);
    assert.equal(labels.length, after.length);
    assert.equal(new Set(labels).size, labels.length, "two keys share a label");
    for (const [index, label] of labels.entries()) {
      const owner = [...old].find(([, shown]) => shown === label)?.[0];
      assert.ok(owner === undefined || owner === after[index], `${label} went from ${owner} to ${after[index]}`);
      assert.ok(labels.every((other, at) => at === index || !other.startsWith(label)), `${label} starts another label`);
      const kept = old.get(after[index]!);
      if (kept !== undefined && label !== kept) assert.ok(labels.some((other, at) => at !== index && (other.startsWith(kept) || kept.startsWith(other))) || after.length > old.size, `${kept} was free and its key got ${label}`);
    }
    return labels;
  };
  assert.deepEqual(check([1, 2], [2, 1]), ["s", "a"]);
  assert.deepEqual(check([1, 2], [9, 2]), ["d", "s"]);
  check([1, 2, 3], [4, 5, 6]);
  check([1, 2, 3], [3]);
  check([1, 2, 3], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  check([1, 2, 3, 4, 5, 6, 7], [7, 20, 21]);
  assert.deepEqual(check([], [1, 2]), ["a", "s"]);
  assert.deepEqual(check([1, 2], []), []);
});

test("keep_labels after the set shrank: a label that starts one that showed is split, so the old spelling never ends early and the target that stays keeps it", () => {
  const letters = [..."asdfghjkl"];
  assert.deepEqual(keep_labels(new Map([[8, "aa"], [9, "as"]]), [8, 9, 100], letters), ["aa", "as", "s"]);
  assert.deepEqual(keep_labels(new Map([[9, "af"]]), [9], letters), ["af"]);
  assert.deepEqual(keep_labels(new Map([[1, "aa"]]), [2, 1], ["a", "s"]), ["s", "aa"]);
  // `shown` names the labels of reads before: the target of `as` is gone, and its spelling still never ends on "a".
  assert.deepEqual(keep_labels(new Map([[2, "s"]]), [2, 3], ["a", "s"], ["s", "as"]), ["s", "aa"]);
  for (const alphabet of [["a", "s"], letters]) {
    let old = new Map(make_labels(60, alphabet).map((label, index) => [index, label]));
    const shown = new Set(old.values());
    let next = 60;
    for (const [kept, added] of [[50, 3], [2, 0], [2, 1], [1, 5], [0, 1], [1, 40], [30, 2]] as const) {
      const keys = [...[...old.keys()].slice(0, kept), ...Array.from({ length: added }, () => next++)];
      const labels = keep_labels(old, keys, alphabet, shown);
      assert.equal(new Set(labels).size, keys.length);
      for (const label of labels) {
        assert.ok([...shown].every((each) => each === label || !each.startsWith(label)), `${label} starts a label that showed`);
        assert.ok(labels.every((each) => each === label || !each.startsWith(label)), `${label} starts another`);
      }
      keys.forEach((key, index) => assert.ok(added > 0 || labels[index] === old.get(key), "a target that stays lost its label with nothing new"));
      old = new Map(keys.map((key, index) => [key, labels[index]!]));
      labels.forEach((label) => shown.add(label));
    }
  }
});
