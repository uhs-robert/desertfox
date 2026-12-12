// List mode on window rows: only window.close lines list windows with a kind. The row ref is the window id, so a close that renumbers the windows never changes which window a mark names. `Wa` and `tab.attach` stay plain.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_session } from "./session_with_list.ts";
import { create_completer } from "../../src/shared/completion/sources.ts";
import type { Peek } from "../../src/shared/completion/live.ts";
import { create_live_source } from "../../src/shared/completion/live.ts";
import { create_word_lookup } from "../../src/shared/completion/word_lookup.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { parse_command_line } from "../../src/shared/registry/command_line.ts";
import { command_meta } from "../../src/shared/registry/commands_file.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import type { CompleteItemsAnswer, WindowItem } from "../../src/shared/messages/content.ts";
import { numbered_windows } from "../../src/background/complete_items.ts";
import type { WindowLike } from "../../src/background/complete_items.ts";
import { make_window_handlers } from "../../src/commands/window.ts";
import type { CommandContext } from "../../src/shared/command.ts";

const COMMANDS = registry.list().map(command_meta);
const lookup = create_word_lookup(COMMANDS, {});
const SOURCES = { search_engines: [], containers: [] };

// The line sits in window 1 (id 10), so the list holds windows 2, 3 and 4, with ids 20, 30 and 40.
const WINDOWS: WindowItem[] = [{ number: 2, title: "two", id: 20 }, { number: 3, title: "three", id: 30 }, { number: 4, title: "four", id: 40 }];

const make = async (line: string) => {
  const live = create_live_source({
    ask: async (kind) => ({ items: kind === "windows" ? WINDOWS : [] }) as CompleteItemsAnswer,
    tabs: () => [],
    groups: () => [],
    all_tabs: () => [],
    on_ready: () => session.source_ready(),
  });
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    peek: ((kind) => (kind === "tabs" || kind === "groups" ? undefined : live.peek(kind))) as Peek,
    complete: create_completer(lookup, COMMANDS, {}, SOURCES, "normal", live),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  session.open(line);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return session;
};

const calls_of = (effect: { kind: string; invocations?: { id: string; args?: Record<string, unknown> }[] }) => (effect.kind === "run_verb" ? effect.invocations! : []);

test("window rows carry their number as the ref on window.close lines, and Tab starts list mode", async () => {
  const session = await make("window.close ");
  assert.deepEqual(session.get_rows().map((row) => [row.kind, row.row_ref]), [["window", "20"], ["window", "30"], ["window", "40"]]);
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_mode(), "list_window");
  assert.equal(session.get_prompt(), "window: ");
});

test("tab.attach and tab.act attach list windows with no kind", async () => {
  for (const line of ["tab.attach ", 'tab.act --attach --window="']) {
    const session = await make(line);
    assert.equal(session.get_rows().length, 3, line);
    assert.deepEqual(session.get_rows().map((row) => row.kind), [undefined, undefined, undefined], line);
  }
});

test("x on windows 2, 3 and 4 sends one close for each window id", async () => {
  const session = await make("window.close ");
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  const effect = session.run("window.close", undefined, { param: "id" });
  const calls = calls_of(effect);
  assert.deepEqual(calls.map((call) => call.args), [{ id: "20" }, { id: "30" }, { id: "40" }]);
  for (const call of calls) assert.equal(check_args(registry.get("window.close")!, call.args ?? {}).ok, true);
  assert.deepEqual(effect.kind === "run_verb" && effect.stale_after_verb, ["windows"]);
});

// Windows ids 10 (the line's), 20, 30, 40 and 50 (private). The window numbers are the places in getAll.
const make_handlers = (open: WindowLike[]) => {
  const closed: number[] = [];
  const handlers = make_window_handlers({
    create: async () => {},
    close: async (id) => {
      closed.push(id);
      open.splice(open.findIndex((window) => window.id === id), 1);
    },
    move_hidden_workspaces_out: async () => {},
    record_batch: (_ids, close) => close(),
    restore_last_closed_window: async () => false,
    windows: async () => open,
    recent_window_ids: async () => [],
    move_tabs_to_window: async () => {},
  });
  return { handlers, closed };
};
const five = (): WindowLike[] => [10, 20, 30, 40, 50].map((id) => ({ id, type: "normal", incognito: id === 50, tabs: [{ id: id * 10 }] }));
const ctx = { tab_id: 100, window_id: 10 } as CommandContext;

test("a window closed between the marks and x does not change which window a marked id closes", async () => {
  const open = five();
  const { handlers, closed } = make_handlers(open);
  // Windows 30 and 40 were marked as numbers 3 and 4. Window 20 (number 2) closes first, so those numbers now name 40 and 50.
  await handlers.close(ctx, { window: "", id: "20" });
  for (const id of ["30", "40"]) await handlers.close(ctx, { window: "", id });
  assert.deepEqual(closed, [20, 30, 40]);
  assert.deepEqual(numbered_windows(open).map((window) => window.id), [10, 50]);
});

test("window.close with an id refuses an unknown window, one of the other privacy and a line whose window left, and closes nothing", async () => {
  const { handlers, closed } = make_handlers(five());
  await assert.rejects(handlers.close(ctx, { window: "", id: "99" }), /No window with id 99/);
  await assert.rejects(handlers.close(ctx, { window: "", id: "50" }), /other privacy/);
  const gone = make_handlers(five().filter((window) => window.id !== 10));
  await assert.rejects(gone.handlers.close(ctx, { window: "1", id: "" }), /no active window/);
  await assert.rejects(gone.handlers.close(ctx, { window: "", id: "20" }), /no active window/);
  assert.deepEqual([closed, gone.closed], [[], []]);
});

test("a blank id and a blank window close the line's own window, and an id wins over a number", async () => {
  const blank = make_handlers(five());
  await blank.handlers.close(ctx, { window: " ", id: " " });
  assert.deepEqual(blank.closed, [10]);
  const both = make_handlers(five());
  await both.handlers.close(ctx, { window: "2", id: "40" });
  assert.deepEqual(both.closed, [40]);
});

test("the schema takes the id omitted, blank or digits and rejects other text", () => {
  const command = registry.get("window.close")!;
  for (const args of [{}, { id: "" }, { id: "40" }, { window: "2", id: "" }]) assert.equal(check_args(command, args, SOURCES).ok, true, JSON.stringify(args));
  assert.equal(check_args(command, { id: "x" }, SOURCES).ok, false);
});
