// `u` and `<C-r>` over a page history that joins, cuts and formats: each takes one command, whatever steps the page made of it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { open_undo_page } from "../support/undo_page.ts";
import type { PageKind } from "../support/undo_page.ts";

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
    assert.equal((await page.press("u")).message, "Nothing to undo", kind);
    page.focus("box");
    await walks(page, [["u", "abc def"], ["<C-r>", "xy def"]], kind);
  }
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
