import type { Peek } from "../../src/shared/completion/live.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_session } from "./session_with_list.ts";
import { LIST_KINDS } from "../../src/cmdline/list_kinds.ts";
import type { ListKind } from "../../src/cmdline/list_kinds.ts";
import { LIST_KIND_HEADS } from "../../src/cmdline/list_kind_heads.ts";
import type { ListKindHead } from "../../src/cmdline/list_kind_heads.ts";
import type { Row } from "../../src/shared/completion/sources.ts";
import type { TabItem } from "../../src/shared/messages/content.ts";

// Rows and the tab model that the test reorders and shrinks, as a source refresh does.
const tab_item = (id: number) => ({ id, number: id, title: `T${id}`, url: "https://x.test/", cookie_store_id: "c" }) as TabItem;
const row_of = (kind: "tab" | "mark", ref: string, extra: Partial<Row> = {}): Row => ({ name: `${kind} ${ref}`, insert: `${kind}${ref} `, description: "", args: "", also_named: [], keywords: [], usage: "", kind: kind as never, row_ref: ref, ...extra });
const tab_row = (id: number) => row_of("tab", String(id), { tab: { id, status: "", flags: [] } });

function make(initial: Row[], initial_tabs: number[] = initial.map((row) => Number(row.row_ref))) {
  let rows = initial;
  let tabs = initial_tabs.map(tab_item);
  const session = create_session({
    history: [],
    parse: () => ({ kind: "error", error: "no" }),
    complete: () => ({ rows: rows as never, start: 0, end: 0, listing: true }),
    peek: ((kind) => (kind === "tabs" ? tabs : undefined)) as Peek,
  });
  session.edit("t");
  return {
    session,
    refresh: (next_rows: Row[], next_tabs: number[] = next_rows.map((row) => Number(row.row_ref))) => {
      rows = next_rows;
      tabs = next_tabs.map(tab_item);
      session.source_ready();
    },
  };
}

const enter_list = (session: ReturnType<typeof make>["session"]) => session.run("cmdline.next_completion", { into_list: true });
const mark = (session: ReturnType<typeof make>["session"]) => session.run("list.select", { action: "toggle" });
const marks = (session: ReturnType<typeof make>["session"]) => [...session.get_marks()].sort();
const highlighted_ref = (session: ReturnType<typeof make>["session"]) => session.get_rows()[session.get_selected()]?.row_ref;

test("a mark is stored under its kind and ref", () => {
  const { session } = make([tab_row(5), tab_row(6)]);
  enter_list(session);
  mark(session);
  assert.deepEqual(marks(session), ["tab:5"]);
  assert.equal(session.get_prompt(), "tab: ");
  assert.equal(session.get_mode(), "list_tab");
});

test("a refresh that re-ranks the rows keeps the cursor and the marks on their refs", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(session);
  mark(session);
  assert.equal(highlighted_ref(session), "6");
  refresh([tab_row(7), tab_row(6), tab_row(5)]);
  assert.equal(highlighted_ref(session), "6");
  assert.equal(session.get_selected(), 1);
  assert.deepEqual(marks(session), ["tab:5"]);
  assert.equal(session.in_list_mode(), true);
});

test("a tab closed under the cursor drops its mark and ends the preview, and a mark elsewhere stays", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(session);
  mark(session);
  mark(session);
  assert.deepEqual(marks(session), ["tab:5", "tab:6"]);
  assert.equal(highlighted_ref(session), "7");
  refresh([tab_row(5), tab_row(6)]);
  assert.equal(session.get_selected(), -1);
  assert.deepEqual(marks(session), ["tab:5", "tab:6"]);
  refresh([tab_row(6)]);
  assert.deepEqual(marks(session), ["tab:6"]);
});

test("a range is rebuilt from the row positions after a refresh re-ranks the rows", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(session);
  session.run("list.select", { action: "range" });
  session.run("list.move", { to: "next" });
  session.run("list.move", { to: "next" });
  assert.deepEqual(marks(session), ["tab:5", "tab:6", "tab:7"]);
  refresh([tab_row(7), tab_row(5), tab_row(6)]);
  assert.equal(highlighted_ref(session), "7");
  assert.deepEqual(marks(session), ["tab:5", "tab:7"], "the anchor and the highlight are now one row apart");
});

test("a click that accepts a row ends the range and keeps the marks", () => {
  const { session } = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(session);
  session.run("list.select", { action: "range" });
  session.run("list.move", { to: "next" });
  assert.equal(session.get_hint()?.includes("range"), true);
  session.pick(2);
  assert.equal(session.get_hint()?.includes("range"), false);
  assert.deepEqual(marks(session), ["tab:5", "tab:6", "tab:7"], "the marks the click extended stay");
});

test("a verb builds its invocation from the kind's target and acts on the marked rows", () => {
  const { session } = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(session);
  mark(session);
  mark(session);
  const effect = session.run("tab.act", { action: "mute" });
  assert.deepEqual(effect, { kind: "run_verb", kind_name: "tab", invocations: [{ id: "tab.act", args: { action: "mute", tabs: "5 6" } }] });
});

test("a removing verb moves the cursor to the first row that stays", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(session);
  session.run("tab.act", { action: "close" });
  refresh([tab_row(6), tab_row(7)]);
  assert.equal(highlighted_ref(session), "6");
});

// A second kind registered for the test, as a kind PR registers its own.
function with_mark_kind(run: () => void) {
  const registry = LIST_KINDS as Record<string, ListKind | undefined>;
  const heads = LIST_KIND_HEADS as Record<string, ListKindHead | undefined>;
  const [kept, kept_head] = [registry.mark, heads.mark];
  heads.mark = { name: "mark", mode: "list_mark", verbs: ["mark.delete", "mark.rename"] };
  registry.mark = { verbs: { "mark.delete": { removes: () => true }, "mark.rename": { removes: () => false } }, live_refs: () => ["a", "b"], target: (refs) => [{ pattern: refs.join("") }] };
  try {
    run();
  } finally {
    registry.mark = kept;
    heads.mark = kept_head;
  }
}

test("marks drop when list mode starts on another kind", () => {
  with_mark_kind(() => {
    const { session } = make([tab_row(5), row_of("mark", "a")], [5]);
    enter_list(session);
    mark(session);
    assert.equal(highlighted_ref(session), "a");
    assert.equal(session.get_mode(), "list_mark", "the mode follows the highlighted row");
    assert.deepEqual(marks(session), ["tab:5"], "the highlight alone changes no mark");
    session.run("list.leave", { to: "typing" });
    session.run("cmdline.next_completion", { into_list: true });
    assert.equal(session.get_mode(), "list_tab");
    assert.deepEqual(marks(session), ["tab:5"], "the list starts on the same kind again");
    session.run("list.leave", { to: "typing" });
    session.run("cmdline.next_completion", { into_list: true });
    assert.equal(highlighted_ref(session), "a");
    assert.deepEqual(marks(session), [], "the list starts on another kind");
  });
});

test("in a mixed list a verb acts on the marked rows of the highlighted row's kind and the note counts the others", () => {
  with_mark_kind(() => {
    const { session } = make([tab_row(5), row_of("mark", "a"), row_of("mark", "b")], [5]);
    enter_list(session);
    mark(session);
    mark(session);
    mark(session);
    assert.deepEqual(marks(session), ["mark:a", "mark:b", "tab:5"]);
    session.run("list.move", { to: "last" });
    const effect = session.run("mark.delete", undefined);
    assert.deepEqual(effect, { kind: "run_verb", kind_name: "mark", invocations: [{ id: "mark.delete", args: { pattern: "ab" } }] });
    assert.equal(session.get_message(), "skipped 1 marked row of another kind");
    session.run("list.move", { to: "first" });
    assert.deepEqual(session.run("tab.act", { action: "mute" }), { kind: "run_verb", kind_name: "tab", invocations: [{ id: "tab.act", args: { action: "mute", tabs: "5" } }] });
    assert.equal(session.get_message(), "skipped 2 marked rows of another kind");
  });
});

test("a kind with two verbs: each runs its own command, and only the removing one moves the cursor", () => {
  with_mark_kind(() => {
    const { session, refresh } = make([row_of("mark", "a"), row_of("mark", "b"), row_of("mark", "c")], []);
    enter_list(session);
    assert.deepEqual(session.run("mark.rename", undefined), { kind: "run_verb", kind_name: "mark", invocations: [{ id: "mark.rename", args: { pattern: "a" } }] });
    refresh([row_of("mark", "a"), row_of("mark", "b"), row_of("mark", "c")], []);
    assert.equal(highlighted_ref(session), "a", "a rename keeps the cursor on its row");
    assert.deepEqual(session.run("mark.delete", undefined), { kind: "run_verb", kind_name: "mark", invocations: [{ id: "mark.delete", args: { pattern: "a" } }] });
    refresh([row_of("mark", "b"), row_of("mark", "c")], []);
    assert.equal(highlighted_ref(session), "b", "a delete moves the cursor to the next row");
  });
});

const invocation_of = (effect: ReturnType<ReturnType<typeof make>["session"]["run"]>) => (effect.kind === "run_verb" ? effect.invocations[0] : undefined);
const move_verb = (session: ReturnType<typeof make>["session"]) => session.run("tab.act", { action: "move" });

test("a move drops marks above the highlighted row below it", () => {
  const { session } = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(session);
  mark(session);
  mark(session);
  assert.deepEqual(invocation_of(move_verb(session)), { id: "tab.act", args: { action: "move", to: "7", side: "after", tabs: "5 6" } });
  assert.deepEqual(marks(session), []);
});

test("a move drops marks below the highlighted row above it, and the topmost mark decides when marks sit on both sides", () => {
  const below = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(below.session);
  below.session.run("list.move", { to: "last" });
  mark(below.session);
  below.session.run("list.move", { to: "first" });
  assert.deepEqual(invocation_of(move_verb(below.session)), { id: "tab.act", args: { action: "move", to: "5", side: "before", tabs: "7" } });
  const both = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(both.session);
  mark(both.session);
  both.session.run("list.move", { to: "last" });
  mark(both.session);
  both.session.run("list.move", { to: "prev" });
  assert.equal(highlighted_ref(both.session), "6");
  assert.deepEqual(invocation_of(move_verb(both.session)), { id: "tab.act", args: { action: "move", to: "6", side: "after", tabs: "5 7" } });
});

test("a move with the highlighted row marked gathers the marks before the next row that stays, else after the last one", () => {
  const middle = make([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  enter_list(middle.session);
  mark(middle.session);
  mark(middle.session);
  middle.session.run("list.move", { to: "prev" });
  assert.equal(highlighted_ref(middle.session), "6");
  assert.deepEqual(invocation_of(move_verb(middle.session)), { id: "tab.act", args: { action: "move", to: "7", side: "before", tabs: "5 6" } });
  const last = make([tab_row(5), tab_row(6), tab_row(7)]);
  enter_list(last.session);
  last.session.run("list.move", { to: "next" });
  mark(last.session);
  mark(last.session);
  last.session.run("list.move", { to: "last" });
  assert.equal(highlighted_ref(last.session), "7");
  assert.deepEqual(invocation_of(move_verb(last.session)), { id: "tab.act", args: { action: "move", to: "5", side: "after", tabs: "6 7" } });
});

test("a move with every row marked shows a note and runs nothing", () => {
  const { session } = make([tab_row(5), tab_row(6)]);
  enter_list(session);
  session.run("list.select", { action: "all" });
  assert.deepEqual(move_verb(session), { kind: "render" });
  assert.match(session.get_message() ?? "", /every row is marked/);
});

test("a move with no marks shows a note and runs nothing", () => {
  const { session } = make([tab_row(5), tab_row(6)]);
  enter_list(session);
  assert.deepEqual(move_verb(session), { kind: "render" });
  assert.match(session.get_message() ?? "", /mark tab rows first/);
});

test("after a move the cursor goes to the first moved tab when the order changes, and a patch with the old order leaves it", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  enter_list(session);
  mark(session);
  mark(session);
  mark(session);
  assert.equal(highlighted_ref(session), "8");
  move_verb(session);
  refresh([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  assert.equal(highlighted_ref(session), "8", "a patch that leaves the order as it was does not count");
  refresh([tab_row(8), tab_row(5), tab_row(6), tab_row(7)]);
  assert.equal(highlighted_ref(session), "5");
  refresh([tab_row(7), tab_row(8), tab_row(5), tab_row(6)]);
  assert.equal(highlighted_ref(session), "5", "the cursor follows its row afterwards as for any row");
});

test("a refused or unchanged move ends the wait, so a later reorder does not pull the highlight", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  enter_list(session);
  mark(session);
  mark(session);
  const effect = move_verb(session);
  assert.equal(effect.kind, "run_verb");
  session.cancel_move(effect.kind === "run_verb" ? effect.move : undefined);
  refresh([tab_row(8), tab_row(5), tab_row(6), tab_row(7)]);
  assert.equal(highlighted_ref(session), "7", "the highlight stays on the row it was on");
});

test("the end of another drop's wait does not end this one", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  enter_list(session);
  mark(session);
  mark(session);
  const effect = move_verb(session);
  session.cancel_move(undefined);
  session.cancel_move({ key: "tab:5", refs: ["5"], to: "7", side: "after" });
  refresh([tab_row(8), tab_row(7), tab_row(5), tab_row(6)]);
  assert.equal(effect.kind === "run_verb" && effect.move !== undefined, true);
  assert.equal(highlighted_ref(session), "5");
});

test("an unrelated order change does not land the highlight, only the moved tabs beside the destination do", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  enter_list(session);
  mark(session);
  move_verb(session);
  refresh([tab_row(9), tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  assert.equal(highlighted_ref(session), "6", "a tab that opened is no drop");
  refresh([tab_row(9), tab_row(6), tab_row(5), tab_row(7), tab_row(8)]);
  assert.equal(highlighted_ref(session), "5");
});

test("marks that already sit beside the destination change no order, so there is no wait", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  enter_list(session);
  session.run("list.move", { to: "next" });
  mark(session);
  mark(session);
  session.run("list.move", { to: "prev" });
  assert.equal(highlighted_ref(session), "7");
  const effect = move_verb(session);
  assert.equal(effect.kind === "run_verb" && effect.move, undefined);
  refresh([tab_row(9), tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  assert.equal(highlighted_ref(session), "7");
});

test("a gather skips the partner of a moving split view when it picks the destination", () => {
  const split_row = (id: number) => row_of("tab", String(id), { tab: { id, status: "", flags: ["split"] } });
  const { session } = make([tab_row(5), split_row(6), split_row(7), tab_row(8)], [5, 6, 7, 8]);
  enter_list(session);
  session.run("list.move", { to: "next" });
  mark(session);
  session.run("list.move", { to: "prev" });
  assert.equal(highlighted_ref(session), "6");
  assert.deepEqual(move_verb(session), { kind: "run_verb", kind_name: "tab", invocations: [{ id: "tab.act", args: { action: "move", to: "8", side: "before", tabs: "6" } }], move: { key: "tab:6", refs: ["6"], to: "8", side: "before" } });
});
test("a highlighted partner of a moving split view is no destination, so the block gathers beside the rows that stay", () => {
  const split_row = (id: number) => row_of("tab", String(id), { tab: { id, status: "", flags: ["split"] } });
  const { session } = make([tab_row(5), split_row(6), split_row(7), tab_row(8)], [5, 6, 7, 8]);
  enter_list(session);
  session.run("list.move", { to: "next" });
  mark(session);
  assert.equal(highlighted_ref(session), "7");
  assert.deepEqual(move_verb(session), { kind: "run_verb", kind_name: "tab", invocations: [{ id: "tab.act", args: { action: "move", to: "8", side: "before", tabs: "6" } }], move: { key: "tab:6", refs: ["6"], to: "8", side: "before" } });
});

test("a moved tab that leaves the model before it arrives elsewhere does not end the wait", () => {
  const { session, refresh } = make([tab_row(5), tab_row(6), tab_row(7), tab_row(8)]);
  enter_list(session);
  mark(session);
  move_verb(session);
  refresh([tab_row(6), tab_row(7), tab_row(8)]);
  assert.equal(highlighted_ref(session), "6", "no landing while a moved tab is missing");
  refresh([tab_row(6), tab_row(5), tab_row(7), tab_row(8)]);
  assert.equal(highlighted_ref(session), "5");
});

test("a second drop that already sits in place ends the wait of the first", () => {
  const muted_row = row_of("tab", "7", { tab: { id: 7, status: "", flags: [] }, muted: true });
  const { session, refresh } = make([tab_row(5), tab_row(6), muted_row]);
  enter_list(session);
  mark(session);
  const first = move_verb(session);
  assert.equal(first.kind === "run_verb" && first.move !== undefined, true);
  // Mark every markable row without moving the highlight, which would end the first wait by itself.
  session.run("list.select", { action: "all" });
  assert.equal(highlighted_ref(session), "6");
  const second = move_verb(session);
  assert.equal(second.kind === "run_verb" && second.move, undefined, "marks 5 and 6 already sit before row 7");
  refresh([tab_row(6), tab_row(5), muted_row]);
  assert.equal(highlighted_ref(session), "6", "the first drop's tab does not pull the highlight");
});
