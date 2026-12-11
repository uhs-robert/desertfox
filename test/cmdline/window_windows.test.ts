// List mode on window rows: only window.close lines list windows with a kind. x closes the marked windows highest number first, because a close renumbers the windows after it, and then clears the marks. `Wa` and `tab.attach` stay plain.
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

// The line sits in window 1, so the list holds windows 2, 3 and 4.
const WINDOWS: WindowItem[] = [{ number: 2, title: "two" }, { number: 3, title: "three" }, { number: 4, title: "four" }];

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
  assert.deepEqual(session.get_rows().map((row) => [row.kind, row.row_ref]), [["window", "2"], ["window", "3"], ["window", "4"]]);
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

test("x on windows 2, 3 and 4 sends the closes highest number first, and clears the marks", async () => {
  const session = await make("window.close ");
  session.run("cmdline.next_completion", { into_list: true });
  session.run("list.select", { action: "all" });
  const effect = session.run("window.close", undefined, { param: "window" });
  const calls = calls_of(effect);
  assert.deepEqual(calls.map((call) => call.args), [{ window: "4" }, { window: "3" }, { window: "2" }]);
  for (const call of calls) assert.equal(check_args(registry.get("window.close")!, call.args ?? {}).ok, true);
  assert.deepEqual(effect.kind === "run_verb" && effect.stale_after_verb, ["windows"]);
  // The marks are gone, so the next x acts on the highlighted row alone.
  assert.deepEqual(calls_of(session.run("window.close", undefined, { param: "window" })).map((call) => call.args), [{ window: "2" }]);
});

// Windows 1 (the line's), 2, 3 and 4 are normal, 5 is private. The handler closes by number, and closing a window shifts the numbers of those after it.
test("running those calls closes the windows numbered 2, 3 and 4, not others", async () => {
  const open: WindowLike[] = [1, 2, 3, 4, 5].map((id) => ({ id: id * 10, type: "normal", incognito: id === 5, tabs: [{ id: id * 100 }] }));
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
  const ctx = { tab_id: 100, window_id: 10 } as CommandContext;
  for (const window of ["4", "3", "2"]) await handlers.close(ctx, { window });
  assert.deepEqual(closed, [40, 30, 20]);
  assert.deepEqual(numbered_windows(open).map((window) => window.id), [10, 50]);
});
