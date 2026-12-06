import assert from "node:assert/strict";
import { test } from "node:test";
import { create_completer } from "../../src/shared/completion/sources.ts";
import { create_session } from "../../src/cmdline/session.ts";
import { parse_command_line } from "../../src/shared/registry/index.ts";
import { COMMAND_ALIASES, COMMANDS, SOURCES, lookup } from "./completion/fixtures.ts";

function make(history: string[] = []) {
  return create_session({
    history,
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    complete: create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES),
  });
}
const tab = (session: ReturnType<typeof make>) => session.run("cmdline.next_completion", undefined);
const shift_tab = (session: ReturnType<typeof make>) => session.run("cmdline.prev_completion", undefined);
const down = (session: ReturnType<typeof make>) => session.run("cmdline.history", { direction: "next" });
const up = (session: ReturnType<typeof make>) => session.run("cmdline.history", { direction: "prev" });
const row_names = (session: ReturnType<typeof make>) => session.get_rows().map((row) => row.name);

test("the list holds every command on an empty line", () => {
  const session = make();
  session.edit("");
  assert.deepEqual(row_names(session), ["mode", "search", "tab", "tab.close", "tab.next", "window.new"]);
});

test("preview cycle: Tab previews row 0, Tab again row 1, Shift-Tab goes back, and the list keeps ranking the typed text", () => {
  const session = make();
  session.edit("tab.");
  const ranked = row_names(session);
  assert.deepEqual(ranked, ["tab", "tab.next", "tab.close"]);
  tab(session);
  assert.equal(session.get_text(), "tab ");
  assert.equal(session.get_selected(), 0);
  tab(session);
  assert.equal(session.get_text(), "tab.next");
  tab(session);
  assert.equal(session.get_text(), "tab.close ");
  shift_tab(session);
  assert.equal(session.get_text(), "tab.next");
  assert.deepEqual(row_names(session), ranked);
  assert.equal(session.get_selected(), 1);
});

test("Tab wraps at both ends and Shift-Tab starts at the last row", () => {
  const session = make();
  session.edit("tab.");
  shift_tab(session);
  assert.equal(session.get_text(), "tab.close ");
  tab(session);
  assert.equal(session.get_text(), "tab ");
});

test("typing resets the cycle: the list ranks the new text and the saved text is gone", () => {
  const session = make();
  session.edit("tab.");
  tab(session);
  tab(session);
  session.edit("tab.nex");
  assert.equal(session.get_selected(), -1);
  assert.deepEqual(row_names(session), ["tab.next"]);
  // The next Tab starts from the new text, not from "tab.".
  tab(session);
  assert.equal(session.get_text(), "tab.next");
});

test("a preview replaces only the word under the caret", () => {
  const session = make();
  session.edit("tab.close --ri", 14);
  tab(session);
  assert.equal(session.get_text(), "tab.close --right ");
  session.edit("tab.close -- now", 11);
  assert.equal(session.get_rows().length, 2);
});

test("Enter runs the line as shown after Tab, and nothing else", () => {
  const session = make();
  session.edit("tn");
  tab(session);
  assert.equal(session.get_text(), "tab.next");
  assert.deepEqual(session.run("cmdline.submit", undefined), { kind: "submit", invocation: { id: "tab.next" }, text: "tab.next" });
});

test("Enter on a previewed command that lacks a value still hits the pre-check", () => {
  const precheck = (invocation: { id: string }) => (invocation.id === "mode.set" ? "mode needs a value" : undefined);
  const session = create_session({ history: [], parse: (text) => parse_command_line(lookup, text, SOURCES), precheck, complete: create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES) });
  session.edit("mod");
  tab(session);
  assert.equal(session.get_text(), "mode ");
  assert.deepEqual(session.run("cmdline.submit", undefined), { kind: "render" });
  assert.equal(session.get_message(), "mode needs a value");
});

test("a single match goes into the line at once with a trailing space, and the list ranks the new text", () => {
  const session = make();
  session.edit("mo");
  tab(session);
  assert.equal(session.get_text(), "mode ");
  assert.equal(session.get_selected(), -1);
  assert.deepEqual(row_names(session), ["ignore", "normal"]);
});

test("Down and Up move and preview like Tab", () => {
  const session = make();
  session.edit("tab.");
  down(session);
  assert.deepEqual([session.get_selected(), session.get_text()], [0, "tab "]);
  down(session);
  assert.deepEqual([session.get_selected(), session.get_text()], [1, "tab.next"]);
  up(session);
  assert.deepEqual([session.get_selected(), session.get_text()], [0, "tab "]);
});

test("Down on the last row and Up on the first row stay put, and neither reaches the history", () => {
  const session = make(["older entry"]);
  session.edit("tab.");
  for (let press = 0; press < 5; press++) down(session);
  assert.deepEqual([session.get_selected(), session.get_text()], [2, "tab.close "]);
  up(session);
  up(session);
  up(session);
  up(session);
  assert.deepEqual([session.get_selected(), session.get_text()], [0, "tab "]);
  assert.deepEqual(row_names(session), ["tab", "tab.next", "tab.close"]);
});

test("Up with nothing selected goes to the last row", () => {
  const session = make();
  session.edit("tab.");
  up(session);
  assert.equal(session.get_selected(), 2);
});

test("with the list closed, Up and Down walk the history", () => {
  const session = make(["first", "second"]);
  session.edit("zzz");
  assert.deepEqual(session.get_rows(), []);
  up(session);
  assert.equal(session.get_text(), "second");
  up(session);
  assert.equal(session.get_text(), "first");
  down(session);
  down(session);
  assert.equal(session.get_text(), "zzz");
});

test("Escape closes the list first, then the line, and Up then walks the history", () => {
  const session = make(["older"]);
  session.edit("tab.");
  assert.deepEqual(session.run("mode.escape", undefined), { kind: "render" });
  assert.deepEqual(session.get_rows(), []);
  assert.equal(session.get_text(), "tab.");
  up(session);
  assert.equal(session.get_text(), "older");
  assert.deepEqual(session.run("mode.escape", undefined), { kind: "close" });
});

test("typing opens the list again after Escape closed it", () => {
  const session = make();
  session.edit("tab.");
  session.run("mode.escape", undefined);
  session.edit("tab.n");
  assert.deepEqual(row_names(session), ["tab.next"]);
});

test("an unknown flag shows no error in the note row until Enter", () => {
  const session = make();
  session.edit("tab.close -x");
  assert.equal(session.get_message(), undefined);
  assert.equal(session.get_hint(), "no match");
  assert.deepEqual(session.run("cmdline.submit", undefined), { kind: "render" });
  assert.match(session.get_message() ?? "", /unknown flag "-x"/);
});

test("the hint is the selected row's usage, else the command's", () => {
  const session = make();
  session.edit("tab.close ");
  assert.match(session.get_hint() ?? "", /^tab\.close /);
  session.edit("tc");
  tab(session);
  assert.match(session.get_hint() ?? "", /^tab\.close /);
});

test("a fresh line keeps Up and Down for the history: `:` Up Enter reruns the last command", () => {
  const session = make(["tab.next", "window.new"]);
  session.open("");
  assert.equal(session.get_rows().length, 6);
  up(session);
  assert.equal(session.get_text(), "window.new");
  up(session);
  assert.equal(session.get_text(), "tab.next");
  down(session);
  assert.equal(session.get_text(), "window.new");
  assert.deepEqual(session.run("cmdline.submit", undefined), { kind: "submit", invocation: { id: "window.new" }, text: "window.new" });
});

test("a prefilled line stays fresh, and typing or Tab ends it so Up and Down move in the list", () => {
  const typed = make(["old"]);
  typed.open("");
  typed.edit("t");
  up(typed);
  assert.equal(typed.get_selected(), typed.get_rows().length - 1);
  assert.notEqual(typed.get_text(), "old");

  const tabbed = make(["old"]);
  tabbed.open("");
  tab(tabbed);
  down(tabbed);
  assert.equal(tabbed.get_selected(), 1);
});

test("Ctrl-u ends the fresh state too", () => {
  const session = make(["old"]);
  session.open("");
  session.run("cmdline.clear", undefined);
  down(session);
  assert.equal(session.get_selected(), 0);
});

test("a caret move with no text change ranks the word at the new caret", () => {
  const session = make();
  session.edit("tab.close --ri");
  assert.equal(session.get_rows()[0]?.name, "--right -r");
  session.set_caret(3);
  assert.ok(session.get_rows().some((row) => row.name === "tab.close"));
  tab(session);
  assert.match(session.get_text(), /^tab\S*\s+--ri$/);
});

test("a typed exact short flag shows its row and no no-match note", () => {
  const session = make();
  session.edit("tab.close -l");
  assert.equal(session.get_rows()[0]?.name, "--left -l");
  assert.notEqual(session.get_hint(), "no match");
  assert.equal(session.get_message(), undefined);
  tab(session);
  assert.equal(session.get_text(), "tab.close --left ");
});

test("pick takes the row at its absolute index, as Tab does, and ranks the new text", () => {
  const session = make();
  session.edit("tab");
  const names = row_names(session);
  session.pick(2);
  assert.equal(session.get_selected(), -1);
  assert.ok(names.length > 2);
  assert.match(session.get_text(), new RegExp(`^${names[2]!.replace(/\./g, "\\.")} ?$`));
});

test("pick out of range or on a closed list does nothing", () => {
  const session = make();
  session.edit("tab");
  session.pick(99);
  session.pick(-1);
  assert.equal(session.get_text(), "tab");
  session.run("mode.escape", undefined);
  session.pick(0);
  assert.equal(session.get_text(), "tab");
});

test("help on a selected command row gives that row's id", () => {
  const session = make();
  session.edit("tab.");
  tab(session);
  const id = session.get_rows()[0]!.id;
  assert.deepEqual(session.run("cmdline.help", undefined), { kind: "help", command_id: id });
});

test("help with no selection uses the typed command word, and says so when there is none", () => {
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    complete: create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES),
    command_id_of: (word) => lookup.find(word)?.id,
  });
  session.edit(":tab.close --right");
  assert.deepEqual(session.run("cmdline.help", undefined), { kind: "help", command_id: "tab.close" });
  session.edit("zzz");
  assert.deepEqual(session.run("cmdline.help", undefined), { kind: "render" });
  assert.equal(session.get_message(), "no command to show help for");
});

test("help on a selected row that is no command shows a note and stays open", () => {
  const session = make();
  session.edit("tab.close --");
  tab(session);
  assert.equal(session.get_rows()[session.get_selected()]?.id, undefined);
  assert.deepEqual(session.run("cmdline.help", undefined), { kind: "render" });
  assert.equal(session.get_message(), "this row has no command help");
});

test("help on a selected row whose command has no help card shows the note", () => {
  const session = create_session({
    history: [],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    complete: create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES),
    has_help: () => false,
  });
  session.edit("tab.");
  tab(session);
  assert.deepEqual(session.run("cmdline.help", undefined), { kind: "render" });
  assert.equal(session.get_message(), "this row has no command help");
});

test("help after a history recall uses the recalled command, not the stale selection", () => {
  const session = create_session({
    history: ["tab.close --right"],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    complete: create_completer(lookup, COMMANDS, COMMAND_ALIASES, SOURCES),
    command_id_of: (word) => lookup.find(word)?.id,
  });
  session.edit("tab.");
  tab(session);
  // With the list closed, Up walks the history.
  session.run("mode.escape", undefined);
  up(session);
  assert.equal(session.get_text(), "tab.close --right");
  assert.deepEqual(session.run("cmdline.help", undefined), { kind: "help", command_id: "tab.close" });
});

test("while rows are on their way, the keys that act on them wait, and Enter and a fresh line's Up do not", () => {
  let completion: { loading?: true; highlight_first?: true } = { loading: true };
  const session = create_session({
    history: ["open earlier"],
    parse: (text) => parse_command_line(lookup, text, SOURCES),
    complete: () => ({ rows: [], start: 0, end: 0, listing: true, ...completion }),
  });
  session.open("");
  // A fresh line's Up and Down recall the history.
  assert.equal(session.waits_for_rows("cmdline.history"), false);
  session.edit("o");
  for (const id of ["cmdline.next_completion", "cmdline.prev_completion", "cmdline.history", "tab.act", "list.select"]) assert.equal(session.waits_for_rows(id), true, id);
  for (const id of ["cmdline.submit", "mode.escape", "cmdline.clear", "cmdline.help"]) assert.equal(session.waits_for_rows(id), false, id);
  // The finder's Enter submits the highlighted row, so it waits for it.
  completion = { loading: true, highlight_first: true };
  session.edit("on");
  assert.equal(session.waits_for_rows("cmdline.submit"), true);
  completion = { highlight_first: true };
  session.edit("one");
  assert.equal(session.waits_for_rows("cmdline.submit"), false);
});

test("Tab with into_list starts list mode only when the row it lands on is a tab, so a bookmark row in a mixed list keeps plain Tab", () => {
  const row = (name: string, tab?: { id: number; status: string; flags: never[] }) => ({ name, insert: name, description: "", args: "", also_named: [], keywords: [], usage: name, ...(tab && { tab, kind: "tab" as const, row_ref: String(tab.id) }) });
  const rows = [row("a bookmark"), row("a tab", { id: 7, status: "", flags: [] })];
  const session = create_session({ history: [], parse: () => ({ kind: "error", error: "no" }), complete: () => ({ rows: rows as never, start: 0, end: 0, listing: true }) });
  session.edit("x");
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_selected(), 0);
  assert.equal(session.in_list_mode(), false, "the bookmark row starts no list mode");
  session.run("cmdline.next_completion", { into_list: true });
  assert.equal(session.get_selected(), 1);
  assert.equal(session.in_list_mode(), true, "the tab row does");
});

test("a pick inside a closed double quote replaces the whole quoted value and adds no second space", () => {
  const session = make();
  const text = 'search --container="Wo" --tab';
  session.edit(text, 'search --container="Wo'.length);
  tab(session);
  assert.equal(session.get_text(), "search --container=Work --tab");
  assert.equal(session.get_caret(), "search --container=Work ".length);
});
