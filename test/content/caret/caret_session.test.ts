import assert from "node:assert/strict";
import { test } from "node:test";
import { create_sessions } from "../../../src/content/caret/caret_session.ts";
import type { Session } from "../../../src/content/caret/caret_session.ts";
import { yank_text } from "../../../src/shared/copy/copy_text.ts";
import type { Mode } from "../../../src/shared/command.ts";
import type { Outcome } from "../../../src/shared/messages/content.ts";
import type {
  CaretMode,
  Cursor,
} from "../../../src/content/caret/selection_state.ts";
import type { TextModel } from "../../../src/content/caret/text_model.ts";

const model_of = (text: string) => ({ text }) as TextModel;

// A host whose mode changes run the sinks at once, as the bundle host does once caret.js is in.
function setup({ text = "alpha beta" } = {}) {
  let mode: Mode = "normal";
  let held = model_of(text);
  let stale = false;
  let foreign: Cursor | number | undefined;
  const log: string[] = [];
  const colors: CaretMode[] = [];
  let ended = 0;
  const sessions_host = {
    get_mode: () => mode,
    set_mode_: (next: Mode) => {
      const left = mode;
      mode = next;
      log.push(`mode ${next}`);
      if (["caret", "visual", "visual_line"].includes(left))
        sessions.exit_(next);
      if (next === "caret" || next === "visual" || next === "visual_line") {
        const failed = sessions.enter_(next);
        if (failed) log.push(`toast ${failed}`);
      }
    },
  };
  const sessions = create_sessions({
    host: sessions_host,
    page_text: {
      current: () =>
        stale ? ((stale = false), (held = model_of(held.text))) : held,
      is_current: (model) => model === held && !stale,
      carry: (_from, index, to) => (index < to.text.length ? index : undefined),
    },
    start_: () =>
      held.text === ""
        ? "No text here"
        : { model_: held, cursor: { anchor: 0, caret: 0 } },
    foreign_move_: () => foreign,
    first_visible_: () => 0,
    paint_: (open: Session) => {
      // The paint draws over any outside move.
      foreign = undefined;
      open.span_ = {
        from: Math.min(open.cursor.anchor, open.cursor.caret),
        to: Math.max(open.cursor.anchor, open.cursor.caret) + 1,
      };
      log.push(`paint ${open.mode} ${open.cursor.anchor}-${open.cursor.caret}`);
    },
    set_mode_colors_: (next) => void colors.push(next),
    ended_: () => void ended++,
  });
  return {
    sessions,
    log,
    colors,
    mode: () => mode,
    set_mode: (next: Mode) => sessions_host.set_mode_(next),
    ended: () => ended,
    click: (index: number) => void (foreign = index),
    drag: (cursor: Cursor) => void (foreign = cursor),
    change_page: (next_text?: string) => {
      stale = true;
      if (next_text !== undefined) held = model_of(next_text);
    },
  };
}

// `/` as `find.open` runs it: a line that opens takes the mode and stays open for the test. Returns the line's answer, settled by `answer`.
function open_search_line(sessions: ReturnType<typeof setup>["sessions"], set_mode: (mode: Mode) => void) {
  let answer!: (outcome: Outcome) => void;
  const ended_refused: string[] = [];
  const opened = sessions.open_search_(
    () => {},
    () => {
      set_mode("cmdline");
      return new Promise<Outcome>((resolve) => (answer = resolve));
    },
    () => void ended_refused.push("ended"),
  );
  return { opened, answer: (outcome: Outcome) => (answer(outcome), opened), ended_refused };
}

test("a handler never starts a session: outside a session mode it enters the mode, and the sink starts it", () => {
  const { sessions, log, mode } = setup();
  assert.equal(sessions.current_(), undefined, "normal mode has a session");
  const open = sessions.require_("caret");
  assert.equal(mode(), "caret");
  assert.equal(typeof open, "object");
  assert.equal(sessions.open_(), open);
  assert.deepEqual(log.slice(0, 2), ["mode caret", "paint caret 0-0"]);
});

test("visual.object's mode is entered from caret and line visual mode, and caret.move keeps any session mode", () => {
  const { sessions, set_mode, mode } = setup();
  set_mode("visual_line");
  assert.equal((sessions.require_("caret") as Session).mode, "visual_line");
  assert.equal(mode(), "visual_line");
  assert.equal((sessions.require_("visual") as Session).mode, "visual");
  assert.equal(mode(), "visual");
  set_mode("caret");
  assert.equal((sessions.require_("visual") as Session).mode, "visual");
});

test("a page with no text starts no session, and the mode goes back to normal", () => {
  const { sessions, mode, log } = setup({ text: "" });
  assert.equal(sessions.require_("caret"), undefined);
  assert.equal(mode(), "normal");
  assert.ok(log.includes("toast No text here"));
});

test("a click in visual mode ends it, and caret mode takes the click before the keymap reads the key", () => {
  const { sessions, set_mode, mode, click } = setup();
  set_mode("visual");
  assert.equal(
    sessions.take_click_(),
    false,
    "no click, yet visual mode ended",
  );
  click(6);
  assert.equal(sessions.take_click_(), true);
  assert.equal(mode(), "caret");
  assert.deepEqual(sessions.open_()!.cursor, { anchor: 6, caret: 6 });
});

test("a click in caret mode moves the caret and keeps the mode, and a drag in visual mode is taken whole", () => {
  const { sessions, set_mode, mode, click, drag } = setup();
  set_mode("caret");
  click(3);
  assert.equal(sessions.take_click_(), false);
  assert.deepEqual((sessions.current_() as Session).cursor, {
    anchor: 3,
    caret: 3,
  });
  set_mode("visual");
  drag({ anchor: 2, caret: 5 });
  assert.equal(sessions.take_click_(), false);
  assert.deepEqual((sessions.current_() as Session).cursor, {
    anchor: 2,
    caret: 5,
  });
  assert.equal(mode(), "visual");
});

test("a step that handlers reach in visual mode after a click runs in caret mode", () => {
  const { sessions, set_mode, mode, click } = setup();
  set_mode("visual");
  click(4);
  const open = sessions.current_() as Session;
  assert.equal(open.mode, "caret");
  assert.equal(mode(), "caret");
});

// R9: the copy settles after v, Escape, v. The new run stays in visual mode.
test("a copy that settles after a new visual run leaves the new run in visual mode", async () => {
  const { sessions, set_mode, mode } = setup();
  set_mode("visual");
  const run = sessions.open_()!.generation_;
  let settle = () => {};
  Object.defineProperty(globalThis, "browser", {
    value: { runtime: { sendMessage: async () => ({ ok: true }) } },
    configurable: true,
  });
  const copy = yank_text(
    { writeText: () => new Promise<void>((done) => (settle = done)) },
    "alpha",
    undefined,
    {
      is_same_session_: () => sessions.is_run_(run),
      toast: () => {},
      leave_visual_: () => set_mode("caret"),
    },
  );
  set_mode("caret");
  set_mode("visual");
  settle();
  await copy;
  assert.equal(mode(), "visual");
});

test("a copy still ends its own visual run after the page changed its text", async () => {
  const { sessions, set_mode, mode, change_page } = setup();
  set_mode("visual");
  const run = sessions.open_()!.generation_;
  change_page();
  sessions.current_();
  assert.equal(sessions.is_run_(run), true);
  set_mode("caret");
  assert.equal(mode(), "caret");
});

// The n/N/*/# pin: a step follows only the run it started from.
// main.ts captures the generation before the await, so a switch to another visual run during the await drops the follow.
test("a step pinned before its await is not the open run once a v during the await started a visual run", () => {
  const { sessions, set_mode } = setup();
  set_mode("caret");
  const open = sessions.open_()!;
  const run = open.generation_;
  set_mode("visual");
  assert.equal(sessions.is_run_(run), false, "the step followed into the new visual run");
  assert.equal(sessions.is_run_(open.generation_), true, "a generation read after the await names the new run");
  set_mode("caret");
  set_mode("visual");
  assert.equal(sessions.is_run_(run), false, "the step followed into a run after v, Escape, v");
});

// visual.act and visual.open, as a macro or a user binding reaches them in caret mode.
test("a selection command refuses in caret mode, and after a click ended visual mode", () => {
  const { sessions, set_mode, click } = setup();
  set_mode("caret");
  assert.equal(sessions.selected_(), "No selection");
  set_mode("visual");
  assert.equal(typeof sessions.selected_(), "object");
  click(3);
  assert.equal(sessions.selected_(), "No selection");
  set_mode("normal");
  assert.equal(sessions.selected_(), "No selection");
});

test("a step whose session ended or was replaced during its await is not the open run", () => {
  const { sessions, set_mode } = setup();
  set_mode("caret");
  const first = sessions.open_()!.generation_;
  set_mode("normal");
  assert.equal(
    sessions.is_run_(first),
    false,
    "the step followed a session that ended",
  );
  set_mode("caret");
  assert.equal(
    sessions.is_run_(first),
    false,
    "the step followed a session that replaced its own",
  );
  assert.equal(
    sessions.is_run_(undefined),
    false,
    "a step from normal mode followed a later session",
  );
});

test("a tab switch or a navigation ends the session, and a step in flight then follows nothing", () => {
  const { sessions, set_mode, ended } = setup();
  set_mode("visual");
  const run = sessions.open_()!.generation_;
  sessions.exit_("page_hidden");
  assert.equal(sessions.open_(), undefined);
  assert.equal(ended(), 1);
  assert.equal(sessions.is_run_(run), false);
});

// R10: the search line holds the session. Enter or Escape paints it before the mode comes back, so entering the mode adopts no stale page selection.
test("the search line keeps the session, and its end paints before the mode comes back", async () => {
  const { sessions, set_mode, mode, log } = setup();
  set_mode("visual");
  sessions.current_();
  open_search_line(sessions, set_mode);
  assert.notEqual(
    sessions.open_(),
    undefined,
    "the search line ended the session",
  );
  log.length = 0;
  await sessions.end_search_(
    Promise.resolve(),
    (open) => {
      open.cursor = { anchor: open.cursor.anchor, caret: 7 };
      log.push("follow");
    },
    () => true,
  );
  assert.equal(mode(), "visual");
  assert.equal(log[0], "follow");
  assert.equal(log[1], "mode visual");
  assert.deepEqual(
    sessions.open_()!.cursor,
    { anchor: 0, caret: 7 },
    "the anchor or the match was lost",
  );
});

// The search line as the host runs it: `/` holds the session and takes the mode, and Enter or Escape leaves the line before the search is stored. `store` and `fail` settle that store.
function search_lines(mode: CaretMode) {
  const session = setup();
  session.set_mode(mode);
  session.sessions.current_();
  const open_line = () => open_search_line(session.sessions, session.set_mode);
  const close_line = (match?: number) => {
    let store!: () => void;
    let fail!: (error: Error) => void;
    const stored = new Promise<void>((resolve, reject) => {
      store = resolve;
      fail = reject;
    });
    session.set_mode("normal");
    const ended = session.sessions.end_search_(stored, (open) => {
      if (match !== undefined) open.cursor = { anchor: open.cursor.anchor, caret: match };
    });
    return { store: () => (store(), ended), fail: (error: Error) => (fail(error), ended) };
  };
  return { ...session, open_line, close_line };
}

for (const session_mode of ["caret", "visual", "visual_line"] as const) {
  // Covers `/` and `?` alike: both open the line through the same hold.
  test(`${session_mode}: a search opened before the last one is stored keeps its line, and its own end brings the mode back`, async () => {
    const { open_line, close_line, mode, sessions } = search_lines(session_mode);
    open_line();
    const first = close_line();
    open_line();
    await first.store();
    assert.equal(mode(), "cmdline", "the ended search closed the new line");
    await close_line().store();
    assert.equal(mode(), session_mode);
    assert.equal(sessions.open_()?.mode, session_mode);
  });

  test(`${session_mode}: Escape with no new search brings the mode back once the search is stored`, async () => {
    const { open_line, close_line, mode } = search_lines(session_mode);
    open_line();
    const search = close_line();
    assert.equal(mode(), "normal");
    await search.store();
    assert.equal(mode(), session_mode);
  });
}

test("two quick rounds of Escape and a new search: only the end of the last search sets the mode, in either order", async () => {
  for (const last_stored_first of [false, true]) {
    const { open_line, close_line, mode, log } = search_lines("visual");
    open_line();
    const first = close_line();
    open_line();
    const second = close_line();
    open_line();
    await first.store();
    await second.store();
    assert.equal(mode(), "cmdline", "an ended search closed the third line");
    const third = close_line();
    log.length = 0;
    await third.store();
    assert.deepEqual(log.filter((entry) => entry === "mode visual"), ["mode visual"]);

    open_line();
    const early = close_line();
    open_line();
    const late = close_line();
    log.length = 0;
    for (const search of last_stored_first ? [late, early] : [early, late]) await search.store();
    assert.equal(mode(), "visual");
    assert.deepEqual(log.filter((entry) => entry === "mode visual"), ["mode visual"]);
  }
});

test("Enter takes the match with the mode, and leaves both alone once a new search is open", async () => {
  const { open_line, close_line, mode, sessions } = search_lines("visual");
  open_line();
  await close_line(7).store();
  assert.equal(mode(), "visual");
  assert.equal(sessions.open_()!.cursor.caret, 7);
  open_line();
  const entered = close_line(3);
  open_line();
  await entered.store();
  assert.equal(mode(), "cmdline", "the entered search closed the new line");
  assert.equal(sessions.open_()!.cursor.caret, 7);
});

test("a search that could not be stored reports it and still brings the mode back, but not over a new line", async () => {
  const { open_line, close_line, mode } = search_lines("visual");
  open_line();
  await assert.rejects(close_line().fail(new Error("no storage")), /no storage/);
  assert.equal(mode(), "visual");
  open_line();
  const failing = close_line();
  open_line();
  await assert.rejects(failing.fail(new Error("no storage")), /no storage/);
  assert.equal(mode(), "cmdline", "the failed search closed the new line");
});

// A mode change in the gap between the end of a search and its store: a `:` line, hints, `i`. Each is newer than the search, so the late end leaves it alone.
const GAP_MODES = ["cmdline", "hint", "insert"] as const;

for (const session_mode of ["caret", "visual", "visual_line"] as const) {
  for (const gap_mode of GAP_MODES) {
    for (const end_key of ["Escape", "Enter"] as const) {
      test(`${session_mode}: ${end_key} then ${gap_mode} before the search is stored keeps ${gap_mode}, and the session ends`, async () => {
        const { open_line, close_line, set_mode, mode, sessions, ended } = search_lines(session_mode);
        open_line();
        const search = close_line(end_key === "Enter" ? 7 : undefined);
        set_mode(gap_mode);
        await search.store();
        assert.equal(mode(), gap_mode, `the ended search undid ${gap_mode}`);
        assert.equal(sessions.open_(), undefined, "the session outlived the way out");
        assert.equal(ended(), 1);
      });
    }
  }

  test(`${session_mode}: a mode change before a store that fails is kept too`, async () => {
    const { open_line, close_line, set_mode, mode } = search_lines(session_mode);
    open_line();
    const failing = close_line();
    set_mode("hint");
    await assert.rejects(failing.fail(new Error("no storage")), /no storage/);
    assert.equal(mode(), "hint");
  });
}

test("v in the gap takes the session into caret mode, and the ended search leaves it there with the session open", async () => {
  const { open_line, close_line, set_mode, mode, sessions, ended } = search_lines("visual");
  open_line();
  const search = close_line(7);
  set_mode("caret");
  await search.store();
  assert.equal(mode(), "caret");
  assert.equal(sessions.open_()?.mode, "caret");
  assert.equal(ended(), 0);
});

// A subframe's line is drawn by the top frame. The search there ends while the line still holds the subframe's mode, and the line's own end, which can come before or after the store, brings normal mode. `line_holds_mode` is the command line's answer whether that line still holds the mode.
function subframe_line(session_mode: CaretMode) {
  const session = search_lines(session_mode);
  session.open_line();
  let line_open = true;
  let store!: () => void;
  const stored = new Promise<void>((resolve) => (store = resolve));
  const ended = session.sessions.end_search_(stored, () => {}, () => line_open);
  const line_end = () => {
    line_open = false;
    session.set_mode("normal");
  };
  return { ...session, store: () => (store(), ended), line_end };
}

test("a subframe search brings the mode back whether its line ends before or after the store", async () => {
  for (const line_ends_first of [true, false]) {
    const { store, line_end, mode } = subframe_line("visual");
    if (line_ends_first) line_end();
    await store();
    assert.equal(mode(), "visual", `line ended ${line_ends_first ? "before" : "after"} the store`);
  }
});

test("a subframe search leaves a : line, hints or insert alone that came after its line ended", async () => {
  for (const gap_mode of GAP_MODES) {
    const { store, line_end, set_mode, mode, sessions, ended } = subframe_line("caret");
    line_end();
    set_mode(gap_mode);
    await store();
    assert.equal(mode(), gap_mode, `the ended search undid ${gap_mode}`);
    assert.equal(sessions.open_(), undefined);
    assert.equal(ended(), 1);
  }
});

// The subframe's line can also end without the top frame's word, after a grace time or in another add-on's panel: the search ends there with no answer about the line, and normal mode follows at once.
test("a subframe search that ends with its line brings the mode back, and leaves a later : line alone", async () => {
  for (const later_line of [false, true]) {
    const { open_line, set_mode, mode, sessions } = search_lines("visual");
    open_line();
    let store!: () => void;
    const ended = sessions.end_search_(new Promise<void>((resolve) => (store = resolve)), () => {});
    set_mode("normal");
    if (later_line) set_mode("cmdline");
    store();
    await ended;
    assert.equal(mode(), later_line ? "cmdline" : "visual");
  }
});

// A command from outside the keys (the native host, the bridge, the popup) sets a mode while the search line is open. That mode closes the line itself, so the search ends with the newer mode already in place.
test("an outside command that starts hints or insert while the search line is open keeps its mode, and the session ends", async () => {
  for (const outside_mode of ["hint", "insert"] as const) {
    const { open_line, set_mode, mode, sessions, ended } = search_lines("visual");
    open_line();
    set_mode(outside_mode);
    let store!: () => void;
    const search_end = sessions.end_search_(new Promise<void>((resolve) => (store = resolve)), () => {});
    store();
    await search_end;
    assert.equal(mode(), outside_mode, `the ended search undid ${outside_mode}`);
    assert.equal(sessions.open_(), undefined);
    assert.equal(ended(), 1);
  }
});

test("in a subframe, an outside command that starts hints or insert leaves the line first, and the late search end keeps that mode", async () => {
  for (const outside_mode of ["hint", "insert"] as const) {
    const { open_line, set_mode, mode, sessions } = search_lines("caret");
    open_line();
    set_mode(outside_mode);
    let store!: () => void;
    // The top frame's word comes after the frame left its line, so the line no longer holds the frame's mode.
    const search_end = sessions.end_search_(new Promise<void>((resolve) => (store = resolve)), () => {}, () => false);
    store();
    await search_end;
    assert.equal(mode(), outside_mode, `the ended search undid ${outside_mode}`);
    assert.equal(sessions.open_(), undefined);
  }
});

test("a session that ended or was replaced during the store gets no mode and no match from the ended search", async () => {
  for (const way_out of ["ended", "replaced"] as const) {
    const { open_line, close_line, set_mode, mode, sessions, log } = search_lines("visual");
    open_line();
    const search = close_line(7);
    sessions.exit_("insert");
    if (way_out === "replaced") set_mode("caret");
    const mode_before = mode();
    log.length = 0;
    await search.store();
    assert.equal(mode(), mode_before, way_out);
    assert.deepEqual(log, [], `${way_out}: the ended search acted`);
  }
});

test("a session that ended during a store that then fails: the error goes on and the ended search sets nothing", async () => {
  const { open_line, close_line, mode, sessions, log } = search_lines("caret");
  open_line();
  const search = close_line();
  sessions.exit_("insert");
  log.length = 0;
  await assert.rejects(search.fail(new Error("no storage")), /no storage/);
  assert.equal(mode(), "normal");
  assert.deepEqual(log, []);
});

// A `/` whose line is refused, as `find.open` runs it. `log` records which of `begin`, `open_line` and `end_refused` ran.
function refused_search(sessions: ReturnType<typeof setup>["sessions"], { takes_mode }: { takes_mode?: (() => void) | undefined } = {}) {
  const log: string[] = [];
  const opened = sessions.open_search_(
    () => void log.push("begin"),
    async () => {
      log.push("open_line");
      // A subframe's line takes the frame's mode before the top frame answers.
      takes_mode?.();
      return { ok: false, message: "The command line is already open" };
    },
    () => {
      log.push("end_refused");
      return sessions.end_search_(Promise.resolve(), () => {});
    },
  );
  return { opened, log };
}

for (const session_mode of ["caret", "visual"] as const) {
  test(`${session_mode}: a refused / before the last search is stored ends its own search, and the mode comes back in either order`, async () => {
    for (const refusal_first of [true, false]) {
      const { open_line, close_line, sessions, mode } = search_lines(session_mode);
      open_line();
      const first = close_line();
      if (!refusal_first) await first.store();
      const { opened, log } = refused_search(sessions);
      await opened;
      await new Promise((resolve) => setImmediate(resolve));
      if (refusal_first) await first.store();
      assert.deepEqual(log, ["begin", "open_line", "end_refused"]);
      assert.equal(mode(), session_mode, refusal_first ? "refusal first" : "store first");
      assert.equal(sessions.open_()?.mode, session_mode);
    }
  });
}

test("a line that opened and then ended, by Escape or by an Enter whose store failed, is not ended as refused", async () => {
  for (const outcome of [{ ok: true, cancelled: true }, { ok: false, message: "no storage" }] as Outcome[]) {
    const { sessions, set_mode, mode } = search_lines("visual");
    const line = open_search_line(sessions, set_mode);
    set_mode("normal");
    let store!: () => void;
    const ended = sessions.end_search_(new Promise<void>((resolve) => (store = resolve)), () => {});
    // Escape answers while the store still runs. A failed Enter answers once the store has failed.
    if (outcome.ok) await line.answer(outcome);
    store();
    await ended;
    if (!outcome.ok) await line.answer(outcome);
    assert.deepEqual(line.ended_refused, [], JSON.stringify(outcome));
    assert.equal(mode(), "visual");
  }
});

test("a / while another line holds the mode begins nothing, and the hold stays with that line's search", async () => {
  // Another search line of the session, then a command from outside the keys runs `/`.
  const { open_line, close_line, sessions, mode } = search_lines("visual");
  open_line();
  const { opened, log } = refused_search(sessions);
  assert.equal((await opened).ok, false);
  assert.deepEqual(log, ["open_line"], "a search began under the other line");
  await close_line().store();
  assert.equal(mode(), "visual", "the other line's search lost its hold");

  // A `:` line, which ended the session.
  const plain = setup();
  plain.set_mode("caret");
  plain.set_mode("cmdline");
  const refused = refused_search(plain.sessions);
  await refused.opened;
  assert.deepEqual(refused.log, ["open_line"]);
});

test("a subframe's refused line holds the frame's mode until its end, which ends the search, so the refusal ends nothing", async () => {
  const { sessions, set_mode } = search_lines("visual");
  const { opened, log } = refused_search(sessions, { takes_mode: () => set_mode("cmdline") });
  await opened;
  assert.deepEqual(log, ["begin", "open_line"]);
});

test("a command line that no search opened ends the session", () => {
  const { sessions, set_mode } = setup();
  set_mode("caret");
  set_mode("cmdline");
  assert.equal(sessions.open_(), undefined);
});

test("a search line from normal mode holds nothing and brings back no mode", async () => {
  const { sessions, set_mode, mode } = setup();
  open_search_line(sessions, set_mode);
  await sessions.end_search_(Promise.resolve(), () =>
    assert.fail("followed a session that was never held"),
  );
  assert.equal(mode(), "cmdline");
});

// A theme read is async. Each switch between caret and visual asks again, and an exit clears the colors, which drops a read still in flight (selection_colors.test.ts).
test("only a mode change asks for the colors, and an exit ends the session's colors", () => {
  const { sessions, set_mode, colors, ended } = setup();
  set_mode("caret");
  sessions.current_();
  set_mode("visual");
  set_mode("caret");
  assert.deepEqual(colors, ["caret", "visual", "caret"]);
  set_mode("normal");
  assert.equal(ended(), 1);
  set_mode("caret");
  assert.deepEqual(colors, ["caret", "visual", "caret", "caret"]);
});

test("a page that lost all its text ends the session on the next step", () => {
  const { sessions, set_mode, mode, change_page } = setup();
  set_mode("caret");
  change_page("");
  assert.equal(sessions.current_(), "No text here");
  assert.equal(mode(), "normal");
  assert.equal(sessions.open_(), undefined);
});

test("a rebuilt page keeps the caret on its character", () => {
  const { sessions, set_mode, change_page } = setup();
  set_mode("caret");
  const open = sessions.open_()!;
  open.cursor = { anchor: 4, caret: 4 };
  const model_before = open.model_;
  change_page();
  const after = sessions.current_() as Session;
  assert.equal(after, open, "the session object changed");
  assert.notEqual(after.model_, model_before);
  assert.deepEqual(after.cursor, { anchor: 4, caret: 4 });
});
