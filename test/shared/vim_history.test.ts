// `u` and `<C-r>` over a page history that joins, cuts and formats: each takes one command, whatever steps the page made of it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { open_undo_page } from "../support/undo_page.ts";
import type { PageKind, VimOutcome } from "../support/undo_page.ts";

type Page = ReturnType<typeof open_undo_page>;

// Presses the keys one by one and checks the text after each, and that none of them says a word.
async function walks(page: Page, steps: [key: string, text: string][], note = ""): Promise<void> {
  for (const [index, [key, text]] of steps.entries()) {
    const outcome = await page.press(key);
    assert.deepEqual([page.box.value, outcome.message], [text, undefined], `${note} step ${index + 1}, ${key}`);
  }
}

const BROWSER_BOXES: PageKind[] = ["field", "bare"];
const EVERY_BOX: PageKind[] = ["field", "bare", "editor", "code"];

test("an insert that the browser joined to the change before it is one u with it, and never leaves the change half undone", async () => {
  for (const kind of BROWSER_BOXES) {
    const page = open_undo_page(kind, "abc def");
    await page.press("cwone<Escape>a two<Escape>");
    assert.equal(page.box.value, "one two def");
    await walks(page, [["u", "abc def"], ["<C-r>", "one two def"], ["u", "abc def"]], kind);
    assert.equal(page.depth(), 0);
  }
});

test("two inserts that the browser joined, with a Replace run after them, come back whole", async () => {
  for (const kind of BROWSER_BOXES) {
    const page = open_undo_page(kind, "");
    await page.press("iO<Escape>Ax<Escape>0Rab<Escape>");
    assert.equal(page.box.value, "ab");
    await walks(page, [["u", "Ox"], ["u", ""], ["<C-r>", "Ox"], ["<C-r>", "ab"], ["u", "Ox"]], kind);
  }
});

test("typing after half of the undo loses nothing but what it replaced, and redo then has nothing", async () => {
  const page = open_undo_page("field", "");
  await page.press("iO<Escape>Ax<Escape>0Rab<Escape>");
  await walks(page, [["u", "Ox"], ["u", ""], ["<C-r>", "Ox"]]);
  await page.press("Az<Escape>");
  assert.equal(page.box.value, "Oxz");
  assert.equal((await page.press("<C-r>")).message, "Nothing to redo");
  await walks(page, [["u", "Ox"], ["u", ""], ["<C-r>", "Ox"], ["<C-r>", "Oxz"]]);
});

test("after an undo of a row split that the browser broke off, one u gives the rows back and the next one invents no text", async () => {
  // Over "ab" the split breaks as the old text shows. Over "xyzw" a step is still to go.
  for (const start of ["ab\nkeep me", "xyzw\nkeep me"]) {
    const page = open_undo_page("bare", start);
    page.page.tears_next_split = true;
    await page.press("3Ra<Enter>b<Escape>");
    await walks(page, [["u", start]], start);
    assert.equal((await page.press("u")).message, "Nothing to undo", start);
    assert.equal((await page.press("<C-r>")).message, "Nothing to redo", start);
    assert.equal(page.box.value, start);
  }
});

test("where the text typed back after a broken-off undo has other markup, the next u has nothing to undo", async () => {
  const page = open_undo_page("bare", "xyzw\nkeep me");
  page.page.tears_next_split = true;
  page.page.break_rewraps = true;
  await page.press("3Ra<Enter>b<Escape>");
  assert.match((await page.press("u")).message!, /could not return/);
  assert.equal(page.box.value, "xyzw\nkeep me");
  for (const [key, message] of [["u", "Nothing to undo"], ["<C-r>", "Nothing to redo"]]) {
    assert.equal((await page.press(key!)).message, message);
    assert.equal(page.box.value, "xyzw\nkeep me");
  }
});

test("a box that the page takes the focus from during a broken-off undo keeps no list, though it shows the wanted text", async () => {
  const page = open_undo_page("bare", "ab\nkeep me");
  page.page.tears_next_split = true;
  await page.press("3Ra<Enter>b<Escape>");
  // At the broken step alone: it is the one that leaves no selection.
  page.page.on_history = () => void (page.page.has_no_selection && page.move_focus("other"));
  assert.match((await page.press("u")).message!, /focus left/);
  assert.equal(page.box.value, "ab\nkeep me");
  page.focus("box");
  assert.equal(page.session.save().history, undefined);
});

test("a count whose later command begins at the row split that breaks off still brings its text back", async () => {
  // Undone, the split of the `s` leaves its character deleted, and that of the `A` shows the old text.
  for (const keys of ["s\n<Escape>", "A\n<Escape>"]) {
    const page = open_undo_page("bare", "abcd\nkeep me");
    page.page.tears_next_split = true;
    await page.press(`${keys}G0x`);
    await walks(page, [["2u", "abcd\nkeep me"]], keys);
    assert.equal((await page.press("u")).message, "Nothing to undo", keys);
    assert.equal((await page.press("<C-r>")).message, "Nothing to redo", keys);
    assert.equal(page.box.value, "abcd\nkeep me");
  }
});

test("a row split with no command of its own that breaks off is not taken twice", async () => {
  const page = open_undo_page("bare", "abcd");
  page.page.tears_next_split = true;
  page.paste("top\n");
  await walks(page, [["u", "abcd"]]);
  assert.equal((await page.press("u")).message, "Nothing to undo");
  assert.equal(page.box.value, "abcd");
});

test("a split that breaks off among pastes takes back no more of them than the count asked for", async () => {
  const page = open_undo_page("bare", "abcd\nkeep me");
  await page.press("0x");
  page.paste("AAA ");
  page.page.tears_next_split = true;
  page.paste("one\n");
  page.paste("two ");
  await walks(page, [["2u", "AAA bcd\nkeep me"]]);
  assert.equal((await page.press("u")).message, "Nothing to undo");
  assert.equal(page.box.value, "AAA bcd\nkeep me");
});

test("u and Ctrl+R of a bold are steps of their own and say nothing", async () => {
  for (const kind of ["bare", "editor"] as const) {
    const page = open_undo_page(kind, "abc");
    page.bold();
    for (const _ of [1, 2]) {
      await walks(page, [["u", "abc"]], kind);
      assert.equal(page.bolds(), 0, kind);
      await walks(page, [["<C-r>", "abc"]], kind);
      assert.equal(page.bolds(), 1, kind);
    }
    await page.press("u");
    assert.equal((await page.press("u")).message, "Nothing to undo", kind);
  }
});

test("a bold beside a Replace run is not taken with it, and the run is not taken in part", async () => {
  for (const kind of ["bare", "editor"] as const) {
    const before = open_undo_page(kind, "abcd");
    before.bold();
    await before.press("Rxy<Escape>");
    await walks(before, [["u", "abcd"]], kind);
    assert.equal(before.bolds(), 1, `${kind}: the bold before the run stays`);
    await walks(before, [["<C-r>", "xycd"], ["u", "abcd"], ["u", "abcd"]], kind);
    assert.equal(before.bolds(), 0, kind);

    const after = open_undo_page(kind, "abcd");
    await after.press("Rxy<Escape>");
    after.bold();
    await walks(after, [["u", "xycd"]], kind);
    assert.equal(after.bolds(), 0, kind);
    await walks(after, [["u", "abcd"], ["<C-r>", "xycd"], ["<C-r>", "xycd"]], kind);
    assert.equal(after.bolds(), 1, kind);
  }
});

test("a count goes on past a bold", async () => {
  for (const kind of ["bare", "editor"] as const) {
    const page = open_undo_page(kind, "abcd");
    await page.press("x");
    page.bold();
    await page.press("x");
    await page.session.run(["u"], undefined, 3);
    assert.deepEqual([page.box.value, page.bolds()], ["abcd", 0], kind);
    await page.session.run(["<C-r>"], undefined, 3);
    assert.deepEqual([page.box.value, page.bolds()], ["cd", 1], kind);
  }
});

test("u of a Replace run takes all of a run whose first step leaves the text as it is, and the older run stays whole", async () => {
  const page = open_undo_page("bare", "tail");
  await page.press("Rqrs<Escape>");
  const older = page.depth();
  // As Firefox does with a blank beside another one: it changes the markup first and then types.
  await page.press("$R");
  page.page.steps_of_next_edit = 2;
  await page.press("x<Escape>");
  assert.equal(page.depth(), older + 2);
  await walks(page, [["u", "qrsl"]]);
  assert.equal(page.depth(), older, "no step of the run is left");
  await walks(page, [["u", "tail"], ["<C-r>", "qrsl"], ["<C-r>", "qrsx"]]);
});

test("a change that types the same word again is one u and one redo", async () => {
  for (const kind of BROWSER_BOXES) {
    const page = open_undo_page(kind, "abc def");
    await page.press("x");
    await page.press("cwbc<Escape>");
    assert.equal(page.box.value, "bc def");
    const made = page.depth();
    await walks(page, [["u", "bc def"]], kind);
    assert.equal(page.depth(), 1, `${kind}: the deletion went with the typing`);
    await walks(page, [["<C-r>", "bc def"]], kind);
    assert.equal(page.depth(), made, kind);
    await walks(page, [["u", "bc def"], ["u", "abc def"]], kind);
  }
});

test("a paste is a step of its own, and the change before it stays whole", async () => {
  for (const kind of EVERY_BOX) {
    const page = open_undo_page(kind, "abc def");
    await page.press("cwxy<Escape>");
    page.paste("P");
    await walks(page, [["u", "xy def"], ["u", "abc def"], ["<C-r>", "xy def"], ["<C-r>", "Pxy def"]], kind);
  }
});

test("the page's own undo inside a change leaves redo and u able to take it whole", async () => {
  for (const kind of BROWSER_BOXES) {
    const page = open_undo_page(kind, "abc def");
    await page.press("cwxy<Escape>");
    page.native_undo();
    assert.equal(page.box.value, " def", "the change is half undone");
    await walks(page, [["<C-r>", "xy def"], ["u", "abc def"], ["<C-r>", "xy def"]], kind);
  }
});

test("the page's own undo in the insert of a change leaves the deletion as the command, and u takes no older one with it", async () => {
  for (const kind of BROWSER_BOXES) {
    const page = open_undo_page(kind, "abc def");
    await page.press("xcwxy");
    page.native_undo();
    await page.press("<Escape>");
    assert.equal(page.box.value, " def");
    await walks(page, [["u", "bc def"], ["u", "abc def"], ["<C-r>", "bc def"], ["<C-r>", " def"], ["<C-r>", "xy def"]], kind);
  }
});

test("a field keeps its commands while another one has the focus", async () => {
  for (const kind of EVERY_BOX) {
    const page = open_undo_page(kind, "abc def");
    await page.press("cwxy<Escape>");
    page.focus("other");
    // The contenteditable boxes of a page share one history, so an edit there would stand on top of this command.
    if (kind !== "bare") {
      assert.equal((await page.press("u")).message, "Nothing to undo", kind);
      await page.press("xx");
    }
    page.focus("box");
    await walks(page, [["u", "abc def"], ["<C-r>", "xy def"]], kind);
  }
});

test("an insert that the focus leaves is a command of the field it was typed in", async () => {
  for (const kind of EVERY_BOX) {
    const page = open_undo_page(kind, "abc def");
    await page.press("x");
    page.pause();
    await page.press("cwfoo");
    page.focus("other");
    page.focus("box");
    await walks(page, [["u", "bc def"], ["u", "abc def"], ["<C-r>", "bc def"], ["<C-r>", "foo def"]], kind);
  }
});

test("an edit that moves the focus is a command of the field it was made in", async () => {
  for (const keys of ["x", "Rq"]) {
    const page = open_undo_page("field", "abc");
    page.page.on_edit = () => page.move_focus("other");
    await page.press(keys);
    page.page.on_edit = () => {};
    assert.equal(page.session.save().history, undefined, `${keys}: the text is in no list of the other field`);
    assert.equal((await page.press("u")).message, "Nothing to undo", `${keys}: the other field has no command`);
    assert.equal(page.other.value, "other");
    page.focus("box");
    await walks(page, [["u", "abc"]], keys);
  }
});

test("a Replace run that the focus leaves ends there, and takes no run of another field or of its own with it", async () => {
  for (const kind of EVERY_BOX) {
    const page = open_undo_page(kind, "abcd", "wxyz");
    page.focus("other");
    await page.press("x");
    page.focus("box");
    page.pause();
    await page.press("RQ");
    page.focus("other");
    page.pause();
    await page.press("RZ<Escape>");
    assert.equal(page.other.value, "Zyz");
    await page.press("u");
    assert.equal(page.other.value, "xyz", kind);
    await page.press("u");
    // The step between is the run of the first box, in the history that the two share.
    assert.deepEqual([page.box.value, page.other.value], kind === "bare" ? ["abcd", "xyz"] : ["Qbcd", "wxyz"], kind);
  }
  const page = open_undo_page("field", "abcd");
  await page.press("RQ");
  page.focus("other");
  page.focus("box");
  await page.press("$RZ<Escape>");
  await walks(page, [["u", "Qbcd"], ["u", "abcd"]]);
});

const EDITS_ELSEWHERE: [name: string, edit: (page: Page) => Promise<unknown> | void][] = [
  ["vim commands", (page) => page.press("xxx")],
  ["a vim change", (page) => page.press("cwnew<Escape>")],
  ["a paste", (page) => page.paste("new")],
  ["typing without vim mode", (page) => page.exec("insertText", "new")],
];
for (const [name, edit] of EDITS_ELSEWHERE)
  test(`${name} in another contenteditable box: u and Ctrl+R refuse while those edits are next, and the command here stays whole`, async () => {
    const page = open_undo_page("bare", "abc def", "uvwxyz");
    page.page.knows_order = true;
    const refused = { ok: false, message: "Edits in another box are in the way" };
    const seen = () => [page.box.value, page.other.value];
    await page.press("cwxy<Escape>");
    page.focus("other");
    await edit(page);
    const edited = page.other.value;
    page.focus("box");
    for (const count of [1, 5]) assert.deepEqual([await page.session.run(["u"], undefined, count), ...seen()], [refused, "xy def", edited]);
    page.focus("other");
    while (page.other.value !== "uvwxyz") assert.equal((await page.press("u")).ok, true);
    assert.deepEqual([await page.press("u"), ...seen()], [{ ok: false, message: "Nothing to undo" }, "xy def", "uvwxyz"]);
    page.focus("box");
    await walks(page, [["u", "abc def"], ["<C-r>", "xy def"]]);
    assert.deepEqual([await page.press("<C-r>"), ...seen()], [{ ok: false, message: "Nothing to redo" }, "xy def", "uvwxyz"]);
    await walks(page, [["u", "abc def"]]);
    page.focus("other");
    assert.deepEqual([await page.press("<C-r>"), ...seen()], [refused, "abc def", "uvwxyz"]);
  });

test("a count that comes to the edits of another box takes the commands above them and says why it stopped", async () => {
  const page = open_undo_page("bare", "abcdef", "uvwxyz");
  page.page.knows_order = true;
  await page.press("x");
  page.focus("other");
  await page.press("x");
  page.focus("box");
  await page.press("xx");
  assert.deepEqual(await page.session.run(["u"], undefined, 5), { ok: false, message: "Edits in another box are in the way" });
  assert.deepEqual([page.box.value, page.other.value], ["bcdef", "vwxyz"]);
  await walks(page, [["<C-r>", "cdef"], ["<C-r>", "def"], ["u", "cdef"], ["u", "bcdef"]]);
});

test("the reason of an edit that the box refused is no reason of the undo after it", async () => {
  const page = open_undo_page("bare", "abc");
  page.box.refusal_ = "Cannot join these rows";
  assert.deepEqual(await page.press("u"), { ok: false, message: "Nothing to undo" });
});

test("commands made after the edits in another box are whole, and the walk of the first of them never comes back through the other box", async () => {
  const page = open_undo_page("bare", "abc def", "uvwxyz");
  await page.press("x");
  page.focus("other");
  await page.press("xx");
  page.focus("box");
  await page.press("cwxy<Escape>");
  // The markup before the command never shows again, so the walk looks on past its start, once.
  const texts: string[] = [];
  page.page.on_history = () => {
    page.box.bolds++;
    texts.push(page.other.value);
  };
  await walks(page, [["u", "bc def"]]);
  assert.deepEqual(texts, ["wxyz", "wxyz", "vwxyz"], "two steps here and one there, and none back");
  assert.equal(page.other.value, "vwxyz");
});

test("a macro that edited another contenteditable box too leaves no way through that box", async () => {
  const page = open_undo_page("bare", "abc", "uvwxyz");
  await page.press("x");
  const before = page.session.history_(page.box)!;
  const older = { ...before, places_: [...before.places_] };
  await page.press("x");
  page.focus("other");
  await page.press("xx");
  page.session.end_replay_(page.box, { ...older, places_: [...older.places_, { text_: "c", came_: undefined, left_: undefined, way_: { cap_: 20, exact_: 3, replay_: true } }], at_: 2 });
  page.focus("box");
  assert.deepEqual([(await page.press("u")).message, page.other.value, page.box.value], ["Nothing to undo", "vwxyz", "c"]);
});

test("in an editor with a history that its box does not know by name, u takes one command", async () => {
  const page = open_undo_page("editor", "abc def");
  page.page.is_unlisted = true;
  await page.press("iz<Escape>");
  page.pause();
  await page.press("cw");
  page.page.is_fast = true;
  await page.press("foo<Escape>");
  assert.equal(page.depth(), 2, "the deletion and the typing are one step");
  await walks(page, [["u", "zabc def"], ["u", "abc def"], ["<C-r>", "zabc def"], ["<C-r>", "foo def"]]);
});

test("o in a one-line input is a command of its own, though its line break makes no step", async () => {
  const page = open_undo_page("field", "foo");
  page.box.localName = "input";
  await page.press("xohi<Escape>");
  assert.equal(page.box.value, "oohi");
  await walks(page, [["u", "oo"], ["u", "foo"], ["<C-r>", "oo"], ["<C-r>", "oohi"]]);
});

test("a rich box that the page empties has nothing to undo, and u says so", async () => {
  const page = open_undo_page("bare", "abc");
  await page.press("x");
  page.script_write("");
  // Firefox still takes the step, in nodes that are no longer in the box.
  page.page.on_history = () => page.script_write("");
  assert.equal((await page.press("u")).message, "Nothing to undo");
  assert.equal(page.box.value, "");
});

test("the places of a field with very large markup go once they are over the limit, and the last command stays whole", async () => {
  const page = open_undo_page("bare", `abcdefgh${"-".repeat(1_500_000)}`);
  for (let count = 0; count < 8; count++) await page.press(count % 2 ? "0Rxy<Escape>" : "0Rpq<Escape>");
  const { places } = page.session.save().history!;
  assert.equal(places.length, 2, "three million characters each, with the markup");
  await page.press("u");
  assert.equal(page.depth(), 14);
});

test("both forms of a place count for the limit where a bold parts them", async () => {
  const page = open_undo_page("bare", "a".repeat(1_000_100));
  for (let count = 0; count < 5; count++) {
    await page.press("x");
    page.bold();
  }
  await page.press("x");
  assert.equal(page.session.save().history!.places.length, 2);
});

test("a walk through older steps of the page keeps the limits too, and drops the redone places that are farthest", async () => {
  const page = open_undo_page("field", "");
  for (let count = 0; count < 30; count++) page.paste(String.fromCharCode(65 + count));
  for (let count = 0; count < 30; count++) await page.press("u");
  assert.equal(page.box.value, "");
  const { places, at } = page.session.save().history!;
  assert.deepEqual([places.length, at, places[0]![0], places[1]![0]], [21, 0, "", "A"]);
  for (let count = 0; count < 30; count++) await page.press("<C-r>");
  assert.equal(page.box.value.length, 30);
  assert.equal(page.session.save().history!.places.length, 21);

  const large = open_undo_page("bare", "a".repeat(1_500_000));
  for (let count = 0; count < 5; count++) (large.box.setSelectionRange(0, 1), large.exec("delete"));
  for (let count = 0; count < 5; count++) await large.press("u");
  assert.equal(large.session.save().history!.places.length, 2);
});

test("a page that moves the focus while the earlier text is typed in leaves the history of each field with it", async () => {
  const page = open_undo_page("field", "12", "abc def");
  page.focus("other");
  await page.press("cwxy<Escape>");
  page.focus("box");
  await page.press("A34<Escape>");
  let writes = 1;
  page.page.on_history = () => void (writes-- > 0 && page.write("0"));
  page.page.on_edit = () => page.move_focus("other");
  await page.press("u");
  page.page.on_edit = () => {};
  assert.equal(page.box.value, "12");
  page.focus("other");
  assert.equal((await page.press("u")).message, undefined);
  assert.equal(page.other.value, "abc def");
  page.focus("box");
  assert.equal((await page.press("u")).message, "Nothing to undo");
  assert.equal(page.box.value, "12");
});

test("a page that refuses the text typed back and moves the focus with it gets no second try in the other field", async () => {
  const page = open_undo_page("field", "1", "OTHER");
  await page.press("A2<Escape>");
  let writes = 1;
  page.page.on_history = () => void (writes-- > 0 && page.write("0"));
  let refusals = 1;
  page.page.on_edit = () => {
    if (refusals-- < 1) return;
    page.write("0");
    page.move_focus("other");
  };
  assert.equal((await page.press("u")).message, "The focus left the field during the undo");
  assert.deepEqual([page.box.value, page.other.value], ["0", "OTHER"]);
});

test("a count in a password field whose first step moves the focus says so", async () => {
  const page = open_undo_page("field", "abc", "OTHER");
  page.page.is_secret = true;
  await page.press("xx");
  page.page.on_history = () => page.move_focus("other");
  assert.equal((page.session.run(["u"], undefined, 2) as VimOutcome).message, "The focus left the field during the undo");
  assert.deepEqual([page.box.value, page.other.value], ["bc", "OTHER"]);
});

test("a count whose first step moves the focus leaves the commands of the other field whole", async () => {
  const page = open_undo_page("field", "abc", "abc def");
  page.focus("other");
  await page.press("cwfoo<Escape>");
  page.focus("box");
  await page.press("xx");
  page.page.on_history = () => page.move_focus("other");
  assert.equal((page.session.run(["u"], undefined, 2) as VimOutcome).message, "The focus left the field during the undo");
  assert.deepEqual([page.box.value, page.other.value], ["bc", "foo def"]);
  page.page.on_history = () => {};
  await page.press("u");
  assert.equal(page.other.value, "abc def");
});

test("markup that changes at every step with no edit leaves the text to decide", async () => {
  for (const kind of ["bare", "editor"] as const) {
    const page = open_undo_page(kind, "abc def");
    page.page.marks_every_step = true;
    await page.press("cwxy<Escape>Rpq<Escape>x");
    const made = page.box.value;
    await walks(page, [["u", "xpqdef"], ["u", "xy def"], ["u", "abc def"], ["<C-r>", "xy def"], ["<C-r>", "xpqdef"], ["<C-r>", made]], kind);
  }
});

test("in a code editor an entry with no text change does not stop a walk, so redo stays", async () => {
  const page = open_undo_page("code", "abc def");
  await page.press("x");
  // The page replaces a word with itself, then the editor merges the typed text into one step over two commands.
  page.paste("");
  await page.press("Aq<Escape>");
  page.page.is_fast = true;
  await page.press("Ar<Escape>");
  assert.equal(page.box.value, "bc defqr");
  const depth = page.depth();
  await walks(page, [["u", "bc def"], ["u", "abc def"], ["<C-r>", "bc def"], ["<C-r>", "bc defqr"]]);
  assert.equal(page.depth(), depth);
  assert.equal(page.left_to_redo(), 0);
});

test("in a code editor a walk that finds no text of its own goes back over such an entry too", async () => {
  const page = open_undo_page("code", "one");
  // The change goes into the step of the paste before it, so the text between them shows nowhere. An empty entry lies below that step.
  page.paste("");
  page.paste("P");
  page.page.is_fast = true;
  await page.press("x");
  page.pause();
  await page.press("$x");
  assert.equal(page.box.value, "Pn");
  await walks(page, [["u", "Pne"], ["u", "one"]]);
  assert.equal(page.left_to_redo(), 2, "nothing was typed in, which would empty the redo");
  await walks(page, [["<C-r>", "Pne"], ["<C-r>", "Pn"]]);
});

test("a page that writes during a walk gets the earlier text typed in, a rich box gets its own text back, and u then stops", async () => {
  const field = open_undo_page("field", "12");
  await field.press("A34<Escape>");
  let writes = 1;
  field.page.on_history = () => void (writes-- > 0 && field.write("0"));
  await walks(field, [["u", "12"]]);
  assert.equal((await field.press("u")).message, "Nothing to undo");
  assert.equal(field.box.value, "12");

  const rich = open_undo_page("bare", "12");
  await rich.press("A34<Escape>");
  writes = 1;
  rich.page.on_history = () => void (writes-- > 0 && rich.write("0"));
  assert.match((await rich.press("u")).message!, /could not return$/);
  assert.equal(rich.box.value, "1234");
  assert.equal((await rich.press("u")).message, "Nothing to undo");
  assert.equal((await rich.press("<C-r>")).message, "Nothing to redo");
});

test("a page that refuses its history in the middle of a walk it took before gets the text from before the key back", async () => {
  const page = open_undo_page("bare", "abcdef");
  await page.press("Rxyz<Escape>");
  await walks(page, [["u", "abcdef"], ["<C-r>", "xyzdef"]]);
  // Firefox does this after some undone row splits: it has no selection then and takes neither undo nor redo.
  page.page.on_history = () => void (page.page.refuses_history = true);
  assert.match((await page.press("u")).message!, /could not return$/);
  assert.equal(page.box.value, "xyzdef");
});

test("a page that refuses the way back of a walk whose count is too high gets the text from before the key back too", async () => {
  const page = open_undo_page("bare", "abcdef");
  await page.press("Rxyz<Escape>");
  await walks(page, [["u", "abcdef"], ["<C-r>", "xyzdef"]]);
  // The steps end one short of the count, so the walk goes back to look by the text alone.
  page.box.history.done.shift();
  page.page.on_history = () => void (page.depth() === 0 && (page.page.refuses_history = true));
  assert.match((await page.press("u")).message!, /could not return$/);
  assert.equal(page.box.value, "xyzdef");
});

test("a page that writes between two commands leaves nothing to undo there, and later commands still go back to its text", async () => {
  const page = open_undo_page("field", "abc");
  await page.press("x");
  page.write("new text");
  assert.equal((await page.press("u")).message, "Nothing to undo");
  await page.press("x");
  await walks(page, [["u", "new text"]]);
  assert.equal((await page.press("u")).message, "Nothing to undo");
  assert.equal(page.box.value, "new text");
});

test("a field that turns into a password loses its texts at the next key or start, and u is one step of the page from then on", async () => {
  for (const look of ["key", "start"] as const) {
    const page = open_undo_page("field", "abcdef");
    await page.press("Rxyz<Escape>");
    page.page.is_secret = true;
    if (look === "key") await page.press("h");
    else {
      page.session.exit("normal");
      page.session.start();
    }
    assert.equal(page.session.save().history, undefined, look);
    await walks(page, [["u", "xycdef"]], look);
    // A field that is no secret any more has no list from before it was one.
    page.page.is_secret = false;
    await walks(page, [["u", "xbcdef"]], look);
  }
});

test("a field that turns into a password loses its texts at a v over a mouse selection too", async () => {
  const page = open_undo_page("field", "abc");
  await page.press("x");
  page.page.is_secret = true;
  page.box.setSelectionRange(0, 2);
  page.session.mouse_up_();
  await page.press("v");
  assert.equal(page.session.save().history, undefined);
});

test("a field that turns into a password in an insert keeps nothing of it, when Escape ends it and when the focus leaves", async () => {
  for (const end of ["Escape", "focus"] as const) {
    const page = open_undo_page("field", "ab");
    await page.press("i");
    page.page.is_secret = true;
    await page.press("HUNTER2");
    if (end === "Escape") await page.press("<Escape>");
    else {
      page.focus("other");
      page.focus("box");
    }
    assert.equal(page.session.save().history, undefined, end);
  }
});

test("a field that turns into a password after a macro with no steps left loses its texts", async () => {
  const page = open_undo_page("field", "abc");
  page.session.end_replay_(page.box, { places_: [{ text_: "abc", came_: undefined, left_: undefined, way_: { cap_: 1 } }], at_: 0, hidden_: 0 });
  page.page.is_secret = true;
  page.session.exit("normal");
  page.session.start();
  assert.equal(page.session.save().history, undefined);
});

test("a long session keeps the last 20 commands and goes on in single steps past them", async () => {
  const page = open_undo_page("field", "a".repeat(40));
  for (let count = 0; count < 25; count++) await page.press("Rbc<Escape>l");
  const lengths = page.session.save().history!.places.length;
  assert.equal(lengths, 21);
  for (let count = 0; count < 20; count++) await page.press("u");
  assert.equal(page.depth(), 10);
  await page.press("u");
  assert.equal(page.depth(), 9);
});
