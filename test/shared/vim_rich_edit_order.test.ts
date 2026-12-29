// The order of the edits in the contenteditable boxes of a page, over a modeled history of the browser: one for all boxes, whose undo takes the newest step wherever it lies.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { RichBox } from "../../src/shared/vim_rich/box.ts";

type Order = typeof import("../../src/shared/vim_rich/edit_order.ts");
type Command = "undo" | "redo";
type Node_ = { isConnected: boolean };
type Box = { form_: string; undo_broke_off_: boolean; count_edit_: () => void; host_: Node_ & { contains: () => boolean; elements: object[]; querySelectorAll: () => object[] } };
type Step = { box: Box; node: Node_; before: string; after: string; joins: "insertText" | "delete" | undefined };
const IN_THE_WAY = "Edits in another box are in the way";

let pages = 0;
// The module keeps the one history of its page, so each page gets a module of its own.
async function open_page() {
  const order = (await import(`../../src/shared/vim_rich/edit_order.ts?${pages++}`)) as Order;
  const done: Step[] = [];
  const undone: Step[] = [];
  let can_join = false;
  const real = (box: Box) => box as unknown as RichBox;
  const box = (form_: string): Box => ({ form_, undo_broke_off_: false, count_edit_: () => {}, host_: { isConnected: true, contains: () => true, elements: [{}], querySelectorAll() { return this.elements; } } });
  const edit = (target: Box, after: string, { type = "insertText", node = { isConnected: true }, is_own = true, is_seen = true, is_heard_before = true, new_elements = undefined as object[] | undefined } = {}): void => {
    order.own_edit.is_on_ = is_own;
    if (is_seen && is_heard_before) order.before_edit(real(target));
    if (new_elements) target.host_.elements = new_elements;
    // Typing joins typing, and a Backspace or Delete joins any deletion, also one of vim mode.
    const kind = type.startsWith("delete") ? "delete" : "insertText";
    const last = done.at(-1);
    if (!is_own && can_join && last?.box === target && last.joins === kind && last.node.isConnected) last.after = after;
    else done.push({ box: target, node, before: target.form_, after, joins: is_own && kind === "insertText" ? undefined : kind });
    undone.length = 0;
    can_join = true;
    target.form_ = after;
    if (is_seen) order.after_edit(real(target), type, node as unknown as Node);
    order.own_edit.is_on_ = false;
  };
  // The browser's own undo or redo. A step on a node that is gone changes nothing and sends no event. `caret` is where it leaves the caret, if not at its own node.
  const step = (command: Command, caret?: Node_): Step | undefined => {
    const [from, to] = command === "undo" ? [done, undone] : [undone, done];
    const taken = from.pop();
    if (!taken) return undefined;
    to.push(taken);
    if (!taken.node.isConnected) return step(command);
    taken.box.form_ = command === "undo" ? taken.before : taken.after;
    order.after_edit(real(taken.box), command === "undo" ? "historyUndo" : "historyRedo", (caret ?? taken.node) as unknown as Node);
    return taken;
  };
  const refusal = (target: Box, command: Command): string | undefined => order.step_refusal(real(target), command);
  // One key of vim mode: the reason it was refused, or the box whose step it took.
  const press = (target: Box, command: Command = "undo"): string | Box | undefined => refusal(target, command) ?? step(command)?.box;
  const next = (command: Command): Step | undefined => (command === "undo" ? done : undone).findLast(({ node }) => node.isConnected);
  return { order, box, real, edit, step, press, refusal, next };
}

test("A, B, A: each box takes its own steps only, and only when they are next, down and up again", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1");
  edit(b, "b2");
  edit(a, "a2");
  assert.equal(press(b), IN_THE_WAY);
  assert.equal(press(a), a);
  assert.equal(press(a), IN_THE_WAY);
  assert.equal(press(b), b);
  assert.equal(press(a), IN_THE_WAY, "one step of the other box is left");
  assert.equal(press(b), b);
  assert.equal(press(b), "", "nothing of its own is left");
  assert.equal(press(a), a);
  assert.deepEqual([a.form_, b.form_], ["a0", "b0"]);
  assert.equal(press(b, "redo"), IN_THE_WAY);
  assert.equal(press(a, "redo"), a);
  assert.equal(press(a, "redo"), IN_THE_WAY);
  assert.equal(press(b, "redo"), b);
  assert.equal(press(a, "redo"), IN_THE_WAY);
  assert.equal(press(b, "redo"), b);
  assert.equal(press(b, "redo"), "");
  assert.equal(press(a, "redo"), a);
  assert.deepEqual([a.form_, b.form_], ["a2", "b2"]);
});

test("markup that looks restored before the last step ends no run, in both directions", async () => {
  for (const is_own of [true, false]) {
    const { box, edit, press } = await open_page();
    const [a, b] = [box("a0"), box("uvw")];
    edit(a, "a1");
    edit(b, "vw", { type: "deleteContentForward", is_own });
    edit(b, "uvw", { is_own: false });
    edit(b, "vw", { type: "deleteContentForward", is_own });
    edit(a, "a2");
    assert.equal(press(a), a);
    assert.equal(press(b), b);
    assert.equal(b.form_, "uvw");
    assert.equal(press(a), IN_THE_WAY);
    assert.equal(press(b), b);
    assert.equal(press(b), b);
    assert.equal(press(a), a);
    assert.equal(press(a, "redo"), a);
    assert.equal(press(b, "redo"), b);
    assert.equal(b.form_, "vw", "as after the last step");
    assert.equal(press(a, "redo"), IN_THE_WAY);
    assert.equal(press(b, "redo"), b);
    assert.equal(press(b, "redo"), b);
    assert.equal(press(a, "redo"), a);
  }
});

test("an editor that undoes with a history of its own shows the old markup, and its steps still lie in the way", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", { is_own: false });
  b.form_ = "b0";
  assert.equal(press(a), IN_THE_WAY);
});

test("the edits of a box that the page removed or cleared are passed, and block again once their nodes are back", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  const node = { isConnected: true };
  edit(a, "a1");
  edit(b, "b1", { node });
  node.isConnected = false;
  assert.equal(press(b), "");
  node.isConnected = true;
  assert.equal(press(a), IN_THE_WAY);
  node.isConnected = false;
  assert.equal(press(a), a);
  assert.equal(press(a, "redo"), a);
});

test("a box that is edited again after the page cleared it takes back the new edits and leaves the other box alone", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  const sent = { isConnected: true };
  edit(a, "a1");
  edit(b, "b1", { node: sent, is_own: false });
  sent.isConnected = false;
  b.form_ = "empty";
  edit(b, "b2", { is_own: false });
  assert.equal(press(b), b);
  assert.equal(b.form_, "empty");
  assert.equal(press(b), "");
  assert.equal(press(a), a);
});

test("an undo that takes the node of the last edit away leaves the rest of the run in the way", async () => {
  const { box, edit, step, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  const [first_row, second_row] = [{ isConnected: true }, { isConnected: true }];
  edit(a, "a1");
  edit(b, "b1", { node: first_row });
  edit(b, "b2", { node: second_row });
  step("undo", first_row);
  second_row.isConnected = false;
  assert.equal(press(a), IN_THE_WAY);
});

test("a new edit after half an undone run goes on with that run", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1");
  edit(b, "b2");
  assert.equal(press(b), b);
  edit(b, "b3");
  assert.equal(press(a), IN_THE_WAY);
  assert.equal(press(b), b);
  assert.equal(press(b), b);
  assert.equal(press(a), a);
});

test("a Backspace right after a deletion of vim mode is one step with it", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("uvw")];
  edit(a, "a1");
  edit(b, "uw", { type: "deleteContentForward" });
  edit(b, "w", { type: "deleteContentBackward", is_own: false });
  assert.equal(press(b), b);
  assert.equal(b.form_, "uvw");
  assert.equal(press(b), "");
  assert.equal(press(a), a);
});

test("markup that the page puts back after the undo ends the run too", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1");
  assert.equal(press(b), b);
  b.form_ = "b0 with no class yet";
  assert.equal(press(a), IN_THE_WAY);
  b.form_ = "b0";
  assert.equal(press(b), "");
  assert.equal(press(a), a);
  assert.equal(press(a, "redo"), a);
  assert.equal(press(b, "redo"), b);
  assert.equal(press(a), IN_THE_WAY);
});

test("an attribute that the page sets on an element and leaves there ends the run all the same", async () => {
  for (const attributes of ['class="seen"', 'id="seen"', 'data-seen="1"', 'aria-label="a &gt; b"', 'data-a="1" class="x y" data-b="2"']) {
    const { box, edit, press } = await open_page();
    const [a, b] = [box("<p>a0</p>"), box("<p>b0</p>")];
    edit(a, "<p>a1</p>");
    edit(b, "<p>b1</p>");
    assert.equal(press(b), b);
    b.form_ = `<p ${attributes}>b0</p>`;
    assert.equal(press(b), "", attributes);
    assert.equal(press(a), a, attributes);
    assert.equal(press(a, "redo"), a, attributes);
    assert.equal(press(b, "redo"), b, attributes);
  }
});

// A deletion right after such an edit is not counted, so the markup alone shows that a step is left.
test("an edit that changes only an attribute stays in the way after the deletion above it is undone", async () => {
  for (const [was, now, brings_element] of [
    ["<p>b</p>", '<p align="center">b</p>', false],
    ["<p>b</p>", '<p style="text-align: center;">b</p>', false],
    ['<a href="x">b</a>', '<a href="y">b</a>', false],
    ["<p>say b</p>", '<p>say id="q" b</p>', false],
    ['<b class="thin">b</b>', '<b class="bold">b</b>', true],
    ["<b>b</b>", '<b data-kind="bold">b</b>', true],
  ] as const) {
    const { box, edit, press } = await open_page();
    const [a, b] = [box("<p>a0</p>"), box(was)];
    const first_elements = b.host_.elements;
    edit(a, "<p>a1</p>");
    edit(b, now, { type: "insertFromPaste", is_own: false, new_elements: brings_element ? [{}] : undefined });
    edit(b, `${now} without a word`, { type: "deleteContentBackward", is_own: false });
    assert.equal(press(b), b);
    assert.equal(b.form_, now);
    assert.equal(press(a), IN_THE_WAY, now);
    assert.equal(press(b), b, now);
    b.host_.elements = first_elements;
    assert.equal(press(a), a, now);
  }
});

test("where the page moved an element or drew it again, an attribute it left keeps the run in the way, and the exact markup ends it", async () => {
  for (const change of ["moved", "drawn again"]) {
    const { box, edit, press } = await open_page();
    const [a, b] = [box("a0"), box("<p>x</p><p>x</p>")];
    const [first, second] = (b.host_.elements = [{}, {}]);
    edit(a, "a1");
    edit(b, "<p>x</p><p>xy</p>");
    assert.equal(press(b), b);
    b.host_.elements = change === "moved" ? [second!, first!] : [{}, second!];
    b.form_ = '<p data-seen="1">x</p><p>x</p>';
    assert.equal(press(a), IN_THE_WAY, change);
    b.form_ = "<p>x</p><p>x</p>";
    assert.equal(press(a), a, change);
  }
});

test("an edit by a page script, which sends no beforeinput, leaves nothing of a box that was just undone", async () => {
  const { box, edit, press } = await open_page();
  const [a, b, c] = [box("a0"), box("b0"), box("c0")];
  edit(c, "c1");
  edit(a, "a1");
  edit(b, "b1");
  assert.equal(press(b), b);
  edit(a, "a2", { type: "formatBold", is_own: false, is_heard_before: false });
  assert.equal(press(b), "");
  assert.equal(press(a), a);
  assert.equal(press(a), a);
  assert.equal(press(a), "", "the next step is the third box's");
  assert.equal(press(c), c);
});

test("two new rows at one caret are one step, so the run ends with the markup before it", async () => {
  const { box, order, real, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", { type: "insertParagraph" });
  // The second Enter joins the first.
  order.own_edit.is_on_ = true;
  order.before_edit(real(b));
  order.after_edit(real(b), "insertParagraph", undefined);
  order.own_edit.is_on_ = false;
  assert.equal(press(b), b);
  assert.equal(press(b), "");
  assert.equal(press(a), a);
});

test("an edit from before the script loaded is known from its first step on", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(b, "b1", { is_seen: false });
  edit(b, "b2", { is_seen: false });
  edit(a, "a1");
  assert.equal(press(a), a);
  assert.equal(press(a), b, "nobody can know this one");
  assert.equal(press(a), "");
  assert.equal(press(b), b);
});

test("a run that a page script began ends once its step is undone, with no markup read", async () => {
  const { box, edit, step, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(a, "a2");
  edit(b, "b1", { is_heard_before: false });
  step("undo");
  assert.equal(press(a), a);
  assert.equal(press(a), a);
});

test("a broken-off undo keeps its step in the way, with its node gone and the old markup back", async () => {
  const { box, order, real, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  const row = { isConnected: true };
  edit(b, "b1");
  edit(a, "a1", { node: row });
  a.form_ = "a0";
  row.isConnected = false;
  assert.equal(press(b), b, "without the call the step looks gone");
  edit(b, "b2");
  const second_row = { isConnected: true };
  edit(a, "a2", { node: second_row });
  second_row.isConnected = false;
  // A box edited last and then removed is no reason to keep its step in place of the broken one.
  const removed = { isConnected: true };
  edit(box("c0"), "c1", { node: removed });
  removed.isConnected = false;
  order.keep_broken_step(real(a));
  assert.equal(press(b), IN_THE_WAY);
});

test("the oldest runs are dropped over a limit, and what lay there is refused from then on", async () => {
  for (const [rounds, size] of [[60, 1], [3, 3_000_000]] as const) {
    const { box, edit, press, next } = await open_page();
    const [a, b] = [box("a".repeat(size)), box("b".repeat(size))];
    for (let round = 0; round < rounds; round++) for (const target of [a, b]) edit(target, `${target.form_.slice(0, size)}${round}`);
    let taken = 0;
    while (typeof press(next("undo")!.box) !== "string") taken++;
    assert.ok(taken >= 2 && taken < rounds * 2, `${taken} steps`);
    assert.deepEqual([press(a), press(b)], [IN_THE_WAY, IN_THE_WAY]);
  }
});

// Typing after an undo is not counted for sure, so over far more rounds a box can still get a step of another one.
test("random edits in three boxes: no key ever takes a step of another box, and no box is refused its own", async () => {
  let state = 7;
  const below = (count: number): number => (state = (state * 48271) % 2147483647) % count;
  let steps = 0;
  for (let round = 0; round < 1500; round++) {
    const { box, edit, press, next } = await open_page();
    const boxes = [box("x"), box("x"), box("x")];
    for (let turn = 0; turn < 40; turn++) {
      const target = boxes[below(3)]!;
      if (below(5) < 2) {
        // Few texts, so the markup of a box often looks restored.
        const is_own = !below(2);
        for (let count = 1 + below(3); count > 0; count--) target.form_.length > 1 ? edit(target, target.form_.slice(1), { type: "deleteContentForward", is_own }) : edit(target, `x${target.form_}`, { is_own });
        continue;
      }
      const command = below(3) ? "undo" : "redo";
      const own = next(command)?.box;
      const answer = press(target, command);
      const what = `round ${round}, turn ${turn}, ${command}`;
      if (own === target) assert.equal(answer, target, what);
      else assert.ok(typeof answer === "string" || answer === undefined, what);
      steps += Number(answer === target);
    }
  }
  assert.ok(steps > 5_000, `only ${steps} steps`);
});

test("only an edit that no undo takes out buries the edits of a box: one of an editor with a history of its own, or a text typed back, as long as its nodes are there", async () => {
  const { order, box, real, edit } = await open_page();
  const [a, plain, editor] = [box("a0"), box("b0"), Object.assign(box("c0"), { own_history_: true })];
  const node = { isConnected: true };
  const is_buried = () => order.is_buried(real(a));
  edit(a, "a1");
  assert.equal(is_buried(), false);
  edit(plain, "b1");
  assert.equal(is_buried(), false, "an undo in the plain box clears the way");
  edit(editor, "c1", { is_own: false, node });
  assert.equal(is_buried(), true);
  assert.equal(order.is_buried(real(editor)), false, "its own edit is the newest");
  node.isConnected = false;
  assert.equal(is_buried(), false);
  order.newest_run()!.is_typed_back_ = true;
  assert.equal(is_buried(), false, "gone all the same");
  edit(plain, "b2");
  order.newest_run()!.is_typed_back_ = true;
  assert.equal(is_buried(), true);
  edit(a, "a2");
  assert.equal(is_buried(), false);
});

test("edits that were taken back go from the order, also where the page left other markup, and those before them stay", async () => {
  const { order, box, edit, press, refusal } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1");
  const below = order.newest_run();
  edit(a, "a2");
  assert.equal(press(a), a);
  a.form_ = "a1 seen";
  assert.equal(refusal(a, "undo"), undefined, "the order still takes the next step for one of this box");
  order.drop_run_above(below);
  assert.equal(refusal(a, "undo"), IN_THE_WAY);
  order.drop_run_above(below);
  assert.equal(press(b), b);
});

// A page button's format: an `input` with no `beforeinput`, and one step of its own.
const BUTTON = { type: "formatBold", is_heard_before: false };
const TYPED = { is_own: false };
const ENTER = { type: "insertParagraph", is_own: false };
const BACKSPACE = { type: "deleteContentBackward", is_own: false };

test("a page button's format as a box's first edit ends once it is undone, and takes no step of the other box", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", BUTTON);
  assert.equal(press(a), IN_THE_WAY);
  assert.equal(press(b), b);
  assert.equal(press(b), "");
  assert.equal(press(a), a);
  assert.equal(press(a, "redo"), a);
  assert.equal(press(b, "redo"), b);
});

test("typing after a page button's format is taken back first, and then the format", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", BUTTON);
  edit(b, "b2", TYPED);
  assert.equal(press(b), b);
  assert.equal(press(a), IN_THE_WAY);
  assert.equal(press(b), b);
  assert.equal(press(b), "");
  assert.equal(press(a), a);
});

test("two commands of page buttons are two steps", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", BUTTON);
  edit(b, "b2", BUTTON);
  assert.equal(press(b), b);
  assert.equal(press(a), IN_THE_WAY);
  assert.equal(press(b), b);
  assert.equal(press(a), a);
});

test("after a page button's format, edits that cancel each other out are all taken back, also where one of them was not counted", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", BUTTON);
  edit(b, "b1 and a row", ENTER);
  edit(b, "b1", BACKSPACE);
  edit(b, "b1 and a row", ENTER);
  for (const form of ["b1", "b1 and a row", "b1", "b0"]) {
    assert.equal(press(a), IN_THE_WAY);
    assert.equal(press(b), b);
    assert.equal(b.form_, form);
  }
  assert.equal(press(a), a);
});

test("edits that cancel each other out are all taken back before the step of another box, also after an undo there", async () => {
  for (const undoes_there of [false, true]) {
    const { box, edit, press } = await open_page();
    const [a, b] = [box("a0"), box("b0")];
    edit(a, "a1");
    if (undoes_there) {
      edit(b, "b1", BUTTON);
      assert.equal(press(b), b);
    }
    edit(b, "b0/", ENTER);
    edit(b, "b0", BACKSPACE);
    edit(b, "b0/", ENTER);
    for (const form of ["b0", "b0/", "b0"]) {
      assert.equal(press(a), IN_THE_WAY);
      assert.equal(press(b), b);
      assert.equal(b.form_, form);
    }
    assert.equal(press(b), "");
    assert.equal(press(a), a);
  }
});

test("two deletions of one button click, which Firefox makes one step, stay in the way", async () => {
  const { box, order, real, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", { type: "deleteContentBackward", is_heard_before: false });
  order.after_edit(real(b), "deleteContentBackward", null);
  assert.equal(press(b), b);
  assert.equal(press(a), IN_THE_WAY);
});

test("a command that a page runs after it cancelled the typing keeps the markup read for the typing", async () => {
  const { box, order, real, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  order.before_edit(real(b));
  edit(b, "b1", { is_heard_before: false });
  b.form_ = "b1 as the page left it";
  assert.equal(press(a), IN_THE_WAY);
  assert.equal(press(b), b);
  b.form_ = "b0 with an element of the page";
  assert.equal(press(a), IN_THE_WAY, "not counted, so the markup has to be back");
});

test("the input that an input method sends with no beforeinput after it composed adds no step", async () => {
  const { box, order, real, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  const row = { isConnected: true };
  edit(a, "a1");
  edit(b, "b1", { type: "insertCompositionText", is_own: false, node: row });
  order.after_edit(real(b), "insertCompositionText", row as unknown as Node);
  assert.equal(press(b), b);
  assert.equal(press(b), "");
  assert.equal(press(a), a);
});

// Vim's own edits join no other step, so each of these three is one.
const type_a_row = (edit: Awaited<ReturnType<typeof open_page>>["edit"], box: Box, from: string): void => {
  edit(box, `${from}1`, TYPED);
  edit(box, `${from}1/`, { type: "insertParagraph" });
  edit(box, `${from}1/2`, TYPED);
};

test("a page button's format in one box leaves the end of the typing in another box to be seen", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(b, "b1", BUTTON);
  type_a_row(edit, a, "a0");
  for (let count = 0; count < 3; count++) assert.equal(press(a), a);
  assert.equal(press(a), "", "no step of the other box");
  assert.equal(press(b), b);
});

test("the next message after a page cleared one that a button's script began ends once it is undone", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  const sent = { isConnected: true };
  edit(b, "emoji", { is_heard_before: false, node: sent });
  sent.isConnected = false;
  b.form_ = "empty";
  type_a_row(edit, b, "empty");
  for (let count = 0; count < 3; count++) assert.equal(press(b), b);
  assert.equal(press(b), "", "no step of the other box");
  assert.equal(press(a), a);
});

test("a page button's format, typing with a new row and a second format are all taken back, and then the other box", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1");
  edit(b, "b1", BUTTON);
  type_a_row(edit, b, "b1");
  edit(b, "b2", BUTTON);
  for (let count = 0; count < 5; count++) assert.equal(press(b), b);
  assert.equal(press(b), "");
  assert.equal(press(a), a);
});

// Vim's own `dd` and `P` of a row.
const DELETE_ROW = { type: "deleteContent" };
const PUT_ROW = { type: "insertHTML" };

for (const [name, first, edits, undone] of [
  ["a new row and a Backspace", "a0", [["a0/", ENTER], ["a0", BACKSPACE]], ["a0/", "a0"]],
  ["a deleted row that is put back", "a0/", [["a0", DELETE_ROW], ["a0/", PUT_ROW]], ["a0", "a0/"]],
  ["a letter typed wrong and erased, then two rows", "a0", [["a0h", TYPED], ["a0", BACKSPACE], ["a0x", TYPED], ["a0x/", ENTER], ["a0x/y", TYPED]], ["a0", "a0h", "a0"]],
  ["a letter and one Backspace too many", "a0", [["a0h", TYPED], ["a0", BACKSPACE], ["a", BACKSPACE]], ["a0h", "a0"]],
] as const)
  test(`${name} over a button's format in another box are all taken back, and then the format there`, async () => {
    const { box, edit, press } = await open_page();
    const [a, b] = [box(first), box("b0")];
    edit(b, "b1", BUTTON);
    for (const [after, kind] of edits) edit(a, after, kind);
    for (const form of undone) {
      assert.equal(press(a), a);
      assert.equal(a.form_, form);
    }
    assert.equal(press(a), "", "no step of the other box");
    assert.equal(press(b), b);
  });

test("over a button's format in a box that the page closed, u takes back a new row and a Backspace, and no step of a third box", async () => {
  for (const closes_first of [true, false]) {
    const { box, edit, press } = await open_page();
    const [a, b, closed] = [box("a0"), box("b0"), box("c0")];
    const node = { isConnected: true };
    edit(a, "a1");
    edit(closed, "c1", { ...BUTTON, node });
    if (closes_first) node.isConnected = false;
    edit(b, "b0/", ENTER);
    edit(b, "b0", BACKSPACE);
    node.isConnected = false;
    assert.equal(press(b), b);
    assert.equal(press(b), b);
    assert.equal(press(b), "");
    assert.equal(press(a), a);
  }
});

test("a button's format made twice in a box whose typing was undone is taken back, over a format in another box", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(a, "a1", BUTTON);
  edit(b, "b0h", TYPED);
  assert.equal(press(b), b);
  edit(b, "b1", BUTTON);
  edit(b, "b0", BUTTON);
  assert.equal(press(b), b);
  assert.equal(press(b), b);
  assert.equal(press(b), "");
  assert.equal(press(a), a);
});

test("a row put back again after an undo is the box's own to take, over a button's format in another box", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0/"), box("b0")];
  edit(b, "b1", BUTTON);
  edit(a, "a0", DELETE_ROW);
  edit(a, "a0/", PUT_ROW);
  assert.equal(press(a), a);
  edit(a, "a0/", PUT_ROW);
  assert.equal(press(a), a);
  assert.equal(a.form_, "a0");
});

type Op = { box: number; kind: "button" | "enter" | "delete" | "type" | Command; is_own: boolean };

// The rounds of the sequence below where a key still takes a step of another box. Each goes wrong without any of the counting too, for the reasons that "Known limits" in docs/design/keys.md names, mostly edits that cancel each other out where one of them is not counted. Any other round fails, so take a number out once its order is safe, and add one only for an order that goes wrong without the change under test too.
const KNOWN_WRONG_ROUNDS = [1208];

test("random edits with page buttons and new rows: no key takes a step of another box outside the known rounds", async () => {
  let state = 7919;
  const below = (count: number): number => (state = (state * 48271) % 2147483647) % count;
  const wrong: number[] = [];
  for (let round = 0; round < 6000; round++) {
    const box_count = 2 + below(2);
    // Each order is drawn whole before it is played, so what one key does never changes the orders after it.
    const ops = Array.from({ length: 6 + below(30) }, (): Op => {
      const target = below(box_count);
      const is_own = !below(2);
      if (below(5) < 3) return { box: target, kind: (["button", "enter", "delete", "type", "type"] as const)[below(5)]!, is_own };
      return { box: target, kind: below(4) ? "undo" : "redo", is_own };
    });
    const { box, edit, press, next } = await open_page();
    const boxes = [box("x"), box("x"), box("x")];
    for (const { box: at, kind, is_own } of ops) {
      const target = boxes[at]!;
      if (kind === "button") edit(target, `${target.form_}*`, BUTTON);
      else if (kind === "enter") edit(target, `${target.form_}/`, { type: "insertParagraph", is_own });
      else if (kind === "type") edit(target, `${target.form_}x`, { is_own });
      else if (kind === "delete") {
        if (target.form_.length > 1) edit(target, target.form_.slice(0, -1), { type: "deleteContentBackward", is_own });
      } else {
        const own = next(kind)?.box;
        const answer = press(target, kind);
        if (own !== target && typeof answer === "object") {
          wrong.push(round);
          break;
        }
      }
    }
  }
  assert.deepEqual(wrong, KNOWN_WRONG_ROUNDS);
});

test("a letter and a Backspace in one box leave a button's edit in another box to be taken back", async () => {
  const { box, edit, press } = await open_page();
  const [a, b] = [box("a0"), box("b0")];
  edit(b, "b1", BUTTON);
  edit(a, "a0h", TYPED);
  edit(a, "a0", BACKSPACE);
  assert.equal(press(a), a);
  assert.equal(press(a), a);
  assert.equal(press(b), b);
});

test("in the one edited box, u reaches a button's edit under a new row and a Backspace", async () => {
  const { box, edit, press } = await open_page();
  const b = box("b0");
  edit(b, "b1", BUTTON);
  edit(b, "b1 and a row", ENTER);
  edit(b, "b1", BACKSPACE);
  for (let count = 0; count < 3; count++) assert.equal(press(b), b);
  assert.equal(b.form_, "b0");
});

// The other side of the random test above, where nothing excuses a refusal.
// With `edits_first`, no edit follows an undo, since Firefox would begin a step for it that the order does not count.
const refused_own_step = async (box_count: number, edits_first: boolean, kinds: readonly ("button" | "enter" | "delete" | "type")[]): Promise<number[]> => {
  let state = 7919;
  const below = (count: number): number => (state = (state * 48271) % 2147483647) % count;
  const refused: number[] = [];
  for (let round = 0; round < 500; round++) {
    const { box, edit, press, next } = await open_page();
    const boxes = Array.from({ length: box_count }, () => box("x"));
    const edited = new Set<Box>();
    for (let turn = 0; turn < 30; turn++) {
      const target = boxes[below(box_count)]!;
      if (edits_first ? turn < 15 : below(5) < 3) {
        const kind = kinds[below(kinds.length)]!;
        // With several boxes a button's edit only begins one, so every later edit of it is counted.
        if (kind === "button") {
          if (box_count === 1 || !edited.has(target)) edit(target, `${target.form_}*`, BUTTON);
        } else if (kind === "enter") edit(target, `${target.form_}/`, ENTER);
        else if (kind === "type") edit(target, `${target.form_}x`, TYPED);
        else if (target.form_.length > 1) edit(target, target.form_.slice(0, -1), BACKSPACE);
        edited.add(target);
        continue;
      }
      const command = below(4) ? "undo" : "redo";
      const own = next(command)?.box;
      const answer = press(target, command);
      if (own === target && answer !== target) {
        refused.push(round);
        break;
      }
    }
  }
  return refused;
};

test("random edits in one box: no key is ever refused the box's next step", async () => {
  assert.deepEqual(await refused_own_step(1, false, ["button", "enter", "delete", "type", "type"]), []);
});

test("random letters and Backspaces in three boxes, some begun by a button's edit, then undo: no box is refused its own step", async () => {
  assert.deepEqual(await refused_own_step(3, true, ["button", "delete", "type", "type"]), []);
});
